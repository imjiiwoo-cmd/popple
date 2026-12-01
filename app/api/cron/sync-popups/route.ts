import { randomUUID } from 'node:crypto'
import { GoogleGenAI } from '@google/genai'
import { getSupabaseServerClient } from '@/lib/supabaseServer'
import {
  getTodayIsoDateKST,
  inferPopupRegion,
  normalizeToIsoDate,
  resolvePopupPosterImage,
} from '@/lib/popups'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const maxDuration = 60

interface NaverSearchConfig {
  query: string
  regionHint: string
}

const NAVER_POPUP_QUERIES: NaverSearchConfig[] = [
  { query: '성수 팝업스토어', regionHint: '성수' },
  { query: '더현대 팝업', regionHint: '더현대' },
  { query: '홍대 팝업스토어', regionHint: '홍대' },
  { query: '잠실 팝업', regionHint: '잠실' },
]

interface CollectedArticle {
  source: 'blog' | 'news'
  regionHint: string
  query: string
  title: string
  description: string
  link: string
  date: string
}

interface ExtractedPopup {
  title: string
  region: string
  location: string
  start_date: string
  end_date: string
  fee: string
  description: string
  image_url: string
  reservation_url: string
  image_query?: string
}

/**
 * HTML 태그 및 기본 HTML 엔티티 제거
 */
function stripHtml(text?: string): string {
  if (!text) return ''
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 제목 중복 판별용 정규화 문자열 생성 (대소문자/공백/특수문자 차이 무시)
 */
function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\-_·.,'"`()[\]{}!?~:/\\]+/g, '')
    .trim()
}

/**
 * CRON_SECRET 검증 + 수동 테스트(?force=true) 허용 로직
 */
function verifyCronAuthorization(request: Request): {
  authorized: boolean
  forced: boolean
  reason?: string
} {
  const { searchParams } = new URL(request.url)
  const forceParam = (searchParams.get('force') || '').toLowerCase()
  const isForced = forceParam === 'true' || forceParam === '1'

  // 브라우저나 Postman에서 ?force=true로 수동 테스트 호출 시 즉시 허용
  if (isForced) {
    return { authorized: true, forced: true }
  }

  const cronSecret = process.env.CRON_SECRET?.trim()
  // CRON_SECRET이 아직 설정되지 않은 개발 환경에서는 허용
  if (!cronSecret) {
    return { authorized: true, forced: false }
  }

  const authHeader = request.headers.get('authorization') || ''
  const headerSecret = request.headers.get('x-cron-secret') || ''
  const querySecret = searchParams.get('secret') || ''

  if (
    authHeader === `Bearer ${cronSecret}` ||
    headerSecret === cronSecret ||
    querySecret === cronSecret
  ) {
    return { authorized: true, forced: false }
  }

  return {
    authorized: false,
    forced: false,
    reason:
      'Unauthorized. Provide Authorization: Bearer <CRON_SECRET>, ?secret=<CRON_SECRET>, or ?force=true for manual testing.',
  }
}

/**
 * 2단계: 네이버 블로그/뉴스 검색 API에서 최신 팝업스토어 게시글 수집
 */
async function collectNaverPopupArticles(
  clientId: string,
  clientSecret: string,
): Promise<{ articles: CollectedArticle[]; errors: string[] }> {
  const errors: string[] = []
  const endpoints: Array<{ type: 'blog' | 'news'; baseUrl: string }> = [
    { type: 'blog', baseUrl: 'https://naveropenapi.apigw.ntruss.com/v1/search/blog.json' },
    { type: 'news', baseUrl: 'https://naveropenapi.apigw.ntruss.com/v1/search/news.json' },
  ]

  const tasks = NAVER_POPUP_QUERIES.flatMap(({ query, regionHint }) =>
    endpoints.map(async ({ type, baseUrl }) => {
      const url = `${baseUrl}?query=${encodeURIComponent(query)}&display=10&sort=date`
      const res = await fetch(url, {
        headers: {
          'X-NCP-APIGW-API-KEY-ID': clientId,
          'X-NCP-APIGW-API-KEY': clientSecret,
        },
        signal: AbortSignal.timeout(7000),
      })

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '')
        throw new Error(`Naver ${type} (${query}) HTTP ${res.status}: ${bodyText.slice(0, 120)}`)
      }

      const data = await res.json()
      const items = Array.isArray(data.items) ? data.items : []

      return items.map((item: Record<string, string>) => ({
        source: type,
        regionHint,
        query,
        title: stripHtml(item.title),
        description: stripHtml(item.description),
        link: (item.originallink || item.link || '').trim(),
        date: (item.postdate || item.pubDate || '').trim(),
      })) as CollectedArticle[]
    }),
  )

  const settled = await Promise.allSettled(tasks)
  const rawArticles: CollectedArticle[] = []

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      rawArticles.push(...result.value)
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason))
    }
  }

  // 링크/제목 기준 중복 게시글 제거
  const seenKeys = new Set<string>()
  const deduped: CollectedArticle[] = []
  for (const article of rawArticles) {
    if (!article.title) continue
    const key = article.link || normalizeTitleForDedup(article.title)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    deduped.push(article)
  }

  return { articles: deduped, errors }
}

/**
 * 3단계: Gemini AI로 수집된 게시글 분석 및 10~15개 진행 중 팝업스토어 JSON 구조화
 */
async function extractPopupsWithGemini(
  apiKey: string,
  articles: CollectedArticle[],
  todayIso: string,
): Promise<{ popups: ExtractedPopup[]; usedModel: string }> {
  const ai = new GoogleGenAI({ apiKey })
  const primaryModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash'
  const modelCandidates = Array.from(
    new Set([primaryModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest']),
  )

  // 각 지역이 고르게 반영되도록 최대 64개 게시글 요약 전달
  const articleDigest = articles
    .slice(0, 64)
    .map(
      (a, idx) =>
        `[${idx + 1}] (${a.source}/${a.regionHint}/${a.date || '최신'}) 제목: ${a.title} | 요약: ${a.description} | 링크: ${a.link}`,
    )
    .join('\n')

  const prompt = `당신은 대한민국 서울 팝업스토어 전문 데이터 큐레이터입니다.
오늘 날짜(한국 표준시 KST)는 ${todayIso}입니다.

아래 [네이버 최신 블로그/뉴스 수집 결과]를 정밀 분석하여, 오늘(${todayIso}) 기준으로 실제로 운영 중이거나 곧 오픈하는 신규 팝업스토어 10~15개를 선별하고 구조화된 JSON 배열로 추출해주세요.

[필수 추출 규칙]
1. 반드시 end_date >= "${todayIso}"인 진행 중 또는 오픈 예정 팝업스토어만 포함하세요. 이미 종료된 과거 팝업은 절대 포함하지 마세요.
2. 상설 매장, 일반 카페/식당, 단순 쇼핑몰 홍보는 제외하고 실제 기간 한정 팝업스토어만 추출하세요.
3. 성수, 더현대, 홍대, 잠실 지역이 최대한 고르게 포함되도록 구성하고, 동일 팝업 중복 항목은 하나로 합치세요.
4. 날짜는 반드시 "YYYY-MM-DD" 형식으로 정확히 기입하세요. 게시글에 월/일만 있으면 오늘(${todayIso}) 기준 합리적인 연도를 보완하고, 종료일이 불명확한 진행 중 팝업은 시작일 기준 14~30일 뒤로 합리적으로 추정하되 end_date >= "${todayIso}"를 지키세요.
5. fee는 입장료와 입장 방식을 함께 명확히 적어주세요. (예: "무료 입장 (사전예약/현장대기)", "무료 입장 (현장 웨이팅)", "입장료 5,000원 (사전예약)")
6. reservation_url은 관련 예약/공식 링크 또는 참고 게시글 URL을 넣고, 없으면 빈 문자열("")로 두세요.
7. 마크다운 코드블록 없이 순수 JSON 배열만 반환하세요.

[출력 JSON 스키마]
[
  {
    "title": "브랜드명 + 팝업스토어 공식 명칭",
    "region": "성수 | 더현대 | 홍대 | 잠실 | 강남 | 서울 중 하나",
    "location": "상세 주소 및 건물/층수 (예: 서울 성동구 연무장길 84 / 서울 영등포구 여의대로 108 더현대 서울 B2)",
    "start_date": "YYYY-MM-DD",
    "end_date": "YYYY-MM-DD",
    "fee": "입장료 및 입장 방식 안내",
    "description": "주요 볼거리, 체험, 한정 굿즈, 혜택 등을 담은 1~2문장 요약 설명",
    "reservation_url": "예약 또는 원문 URL",
    "image_query": "포스터 이미지 검색용 핵심 키워드 (예: 브랜드명 성수 팝업스토어 포스터)"
  }
]

[네이버 최신 블로그/뉴스 수집 결과]
${articleDigest}`

  let lastError: unknown = null

  for (const model of modelCandidates) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      })

      const rawText = response.text?.trim()
      if (!rawText) {
        throw new Error(`Empty Gemini response from model ${model}`)
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim()

      let parsed: unknown
      try {
        parsed = JSON.parse(cleaned)
      } catch {
        const arrayMatch = cleaned.match(/\[[\s\S]*\]/)
        if (!arrayMatch) {
          throw new Error(`Invalid JSON structure from model ${model}`)
        }
        parsed = JSON.parse(arrayMatch[0])
      }

      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { popups?: unknown[] }).popups)
          ? (parsed as { popups: unknown[] }).popups
          : []

      const validPopups: ExtractedPopup[] = []

      for (const rawItem of list) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const item = rawItem as Record<string, unknown>

        const title = String(item.title || '').trim()
        if (!title || title.length < 2) continue

        let startDate = normalizeToIsoDate(String(item.start_date || ''))
        let endDate = normalizeToIsoDate(String(item.end_date || ''))

        if (!endDate) continue
        if (!startDate) startDate = todayIso
        if (startDate > endDate) {
          const tmp = startDate
          startDate = endDate
          endDate = tmp
        }

        // 오늘 날짜 기준 이미 종료된 팝업 차단
        if (endDate < todayIso) continue

        const location = String(item.location || '').trim()
        const rawRegion = String(item.region || '').trim()
        const allowedRegions = new Set(['성수', '더현대', '홍대', '잠실', '강남', '서울'])
        const region = allowedRegions.has(rawRegion)
          ? rawRegion
          : inferPopupRegion(location, title)

        const rawUrl = String(item.reservation_url || '').trim()
        const reservationUrl = rawUrl.startsWith('http') ? rawUrl : ''

        validPopups.push({
          title,
          region,
          location: location || `[${region}] 서울 팝업존`,
          start_date: startDate,
          end_date: endDate,
          fee: String(item.fee || '').trim() || '무료 입장 (현장 대기)',
          description:
            String(item.description || '').trim() ||
            `${title} 팝업스토어에서 다양한 체험과 굿즈를 만나보세요.`,
          image_url: '',
          reservation_url: reservationUrl,
          image_query: String(item.image_query || '').trim() || `${title} 포스터`,
        })
      }

      if (validPopups.length > 0) {
        return { popups: validPopups.slice(0, 15), usedModel: model }
      }

      throw new Error(`Model ${model} returned 0 valid active popups`)
    } catch (err) {
      lastError = err
      console.warn(`[sync-popups] Gemini model ${model} failed:`, err)
    }
  }

  throw new Error(
    `All Gemini models failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

/**
 * 4단계: 신규 팝업 포스터 이미지 병렬 보강 (전체 최대 8초 타임아웃)
 */
async function enrichPopupImages(
  popups: ExtractedPopup[],
  naverClientId: string,
  naverClientSecret: string,
): Promise<void> {
  const tasks = popups.map(async (popup) => {
    const resolved = await resolvePopupPosterImage(
      popup.title,
      [popup.reservation_url],
      naverClientId,
      naverClientSecret,
      popup.image_query,
    )
    if (resolved) {
      popup.image_url = resolved
    }
  })

  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => setTimeout(resolve, 8000)),
  ])
}

/**
 * 핵심 파이프라인 실행기 (GET/POST 공용)
 */
async function runPopupSyncPipeline(request: Request): Promise<Response> {
  const startedAt = new Date().toISOString()
  const auth = verifyCronAuthorization(request)

  if (!auth.authorized) {
    return Response.json(
      {
        success: false,
        error: auth.reason || 'Unauthorized',
      },
      { status: 401 },
    )
  }

  const todayIso = getTodayIsoDateKST()
  const supabase = getSupabaseServerClient()

  const warnings: string[] = []
  let deletedExpiredCount = 0

  // =========================================================================
  // 1) 만료 데이터 자동 삭제: end_date < 오늘 날짜
  // =========================================================================
  try {
    const { data: deletedRows, error: deleteError } = await supabase
      .from('popups')
      .delete()
      .lt('end_date', todayIso)
      .select('id, title, end_date')

    if (deleteError) {
      warnings.push(`Expired delete warning: ${deleteError.message}`)
      console.warn('[sync-popups] Expired popup delete error:', deleteError.message)
    } else if (Array.isArray(deletedRows)) {
      deletedExpiredCount = deletedRows.length
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    warnings.push(`Expired delete exception: ${msg}`)
    console.warn('[sync-popups] Expired popup delete exception:', msg)
  }

  // 필수 API 키 확인
  const naverClientId = process.env.NAVER_CLIENT_ID?.trim()
  const naverClientSecret = process.env.NAVER_CLIENT_SECRET?.trim()
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim()

  if (!naverClientId || !naverClientSecret) {
    return Response.json(
      {
        success: false,
        error: 'NAVER_CLIENT_ID 또는 NAVER_CLIENT_SECRET 환경변수가 설정되지 않았습니다.',
        todayKST: todayIso,
        stats: { deletedExpiredCount },
        warnings,
      },
      { status: 500 },
    )
  }

  if (!geminiApiKey || geminiApiKey === 'your_gemini_api_key_here') {
    return Response.json(
      {
        success: false,
        error: 'GEMINI_API_KEY 환경변수가 설정되지 않았습니다.',
        todayKST: todayIso,
        stats: { deletedExpiredCount },
        warnings,
      },
      { status: 500 },
    )
  }

  // =========================================================================
  // 2) 최신 팝업 수집: 네이버 블로그/뉴스 API
  // =========================================================================
  const { articles, errors: naverErrors } = await collectNaverPopupArticles(
    naverClientId,
    naverClientSecret,
  )
  if (naverErrors.length > 0) {
    warnings.push(...naverErrors)
  }

  if (articles.length === 0) {
    return Response.json(
      {
        success: false,
        error: '네이버 검색 API에서 팝업스토어 게시글을 수집하지 못했습니다.',
        todayKST: todayIso,
        stats: { deletedExpiredCount, naverArticlesCollected: 0 },
        warnings,
      },
      { status: 502 },
    )
  }

  // =========================================================================
  // 3) Gemini AI 데이터 구조화 (진행 중 신규 팝업 10~15개 JSON 추출)
  // =========================================================================
  let extractedPopups: ExtractedPopup[] = []
  let usedGeminiModel = ''

  try {
    const geminiResult = await extractPopupsWithGemini(geminiApiKey, articles, todayIso)
    extractedPopups = geminiResult.popups
    usedGeminiModel = geminiResult.usedModel
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return Response.json(
      {
        success: false,
        error: `Gemini 팝업 데이터 구조화 실패: ${msg}`,
        todayKST: todayIso,
        stats: {
          deletedExpiredCount,
          naverArticlesCollected: articles.length,
        },
        warnings,
      },
      { status: 502 },
    )
  }

  // =========================================================================
  // 4) 기존 테이블 중복 제목 필터링 + 포스터 보강 + Supabase 저장 (Upsert)
  // =========================================================================
  const existingNormalizedTitles = new Set<string>()
  try {
    const { data: existingRows, error: existingErr } = await supabase
      .from('popups')
      .select('id, title')

    if (existingErr) {
      warnings.push(`Existing popups read warning: ${existingErr.message}`)
    } else if (Array.isArray(existingRows)) {
      for (const row of existingRows) {
        if (row?.title) {
          existingNormalizedTitles.add(normalizeTitleForDedup(String(row.title)))
        }
      }
    }
  } catch (err) {
    warnings.push(`Existing popups read exception: ${err instanceof Error ? err.message : String(err)}`)
  }

  const newPopups: ExtractedPopup[] = []
  const skippedTitles: string[] = []
  const batchSeenTitles = new Set<string>()

  for (const popup of extractedPopups) {
    const norm = normalizeTitleForDedup(popup.title)
    if (!norm || existingNormalizedTitles.has(norm) || batchSeenTitles.has(norm)) {
      skippedTitles.push(popup.title)
      continue
    }
    batchSeenTitles.add(norm)
    newPopups.push(popup)
  }

  // 신규 팝업만 대상으로 og:image + 네이버 이미지 검색 API로 포스터 URL 보강
  if (newPopups.length > 0) {
    await enrichPopupImages(newPopups, naverClientId, naverClientSecret)
  }

  let insertedRows: Array<{ id?: string; title?: string }> = []

  if (newPopups.length > 0) {
    const rowsPayload = newPopups.map((p) => ({
      title: p.title,
      region: p.region,
      location: p.location,
      start_date: p.start_date,
      end_date: p.end_date,
      fee: p.fee,
      description: p.description,
      image_url: p.image_url,
      reservation_url: p.reservation_url,
    }))

    // 1차 시도: DB의 id default(gen_random_uuid / identity)를 활용해 일괄 저장
    let insertResult = await supabase
      .from('popups')
      .insert(rowsPayload)
      .select('id, title')

    // 테이블 id 컬럼에 default 값이 없는 스키마(NOT NULL)라면 UUID를 직접 생성해 재시도
    if (
      insertResult.error &&
      insertResult.error.message.toLowerCase().includes('null value in column "id"')
    ) {
      const payloadWithIds = rowsPayload.map((row) => ({
        id: randomUUID(),
        ...row,
      }))
      insertResult = await supabase
        .from('popups')
        .insert(payloadWithIds)
        .select('id, title')
    }

    if (insertResult.error) {
      // 일부 중복 제약(23505) 등으로 일괄 실패한 경우, 건별 저장(중복 스킵)으로 안전 처리
      if (
        insertResult.error.code === '23505' ||
        insertResult.error.message.toLowerCase().includes('duplicate')
      ) {
        const individualInserted: Array<{ id?: string; title?: string }> = []
        for (const row of rowsPayload) {
          let singleRes = await supabase
            .from('popups')
            .insert(row)
            .select('id, title')

          if (
            singleRes.error &&
            singleRes.error.message.toLowerCase().includes('null value in column "id"')
          ) {
            singleRes = await supabase
              .from('popups')
              .insert({ id: randomUUID(), ...row })
              .select('id, title')
          }

          if (!singleRes.error && Array.isArray(singleRes.data)) {
            individualInserted.push(...singleRes.data)
          } else if (singleRes.error) {
            skippedTitles.push(row.title)
          }
        }
        insertedRows = individualInserted
      } else {
        return Response.json(
          {
            success: false,
            error: `Supabase public.popups 저장 실패: ${insertResult.error.message}`,
            hint: 'Supabase SQL Editor에서 supabase/popups_schema.sql을 실행하고 SUPABASE_SERVICE_ROLE_KEY(또는 RLS 쓰기 정책)를 확인해주세요.',
            todayKST: todayIso,
            stats: {
              deletedExpiredCount,
              naverArticlesCollected: articles.length,
              geminiExtractedCount: extractedPopups.length,
              skippedDuplicatesCount: skippedTitles.length,
              insertedCount: 0,
            },
            warnings,
          },
          { status: 500 },
        )
      }
    } else if (Array.isArray(insertResult.data)) {
      insertedRows = insertResult.data
    }
  }

  return Response.json({
    success: true,
    executedAt: startedAt,
    completedAt: new Date().toISOString(),
    todayKST: todayIso,
    forced: auth.forced,
    usedGeminiModel,
    stats: {
      deletedExpiredCount,
      naverArticlesCollected: articles.length,
      geminiExtractedCount: extractedPopups.length,
      skippedDuplicatesCount: skippedTitles.length,
      insertedCount: insertedRows.length,
    },
    insertedTitles: insertedRows.map((r) => r.title).filter(Boolean),
    skippedTitles,
    warnings,
  })
}

export async function GET(request: Request) {
  return runPopupSyncPipeline(request)
}

export async function POST(request: Request) {
  return runPopupSyncPipeline(request)
}
