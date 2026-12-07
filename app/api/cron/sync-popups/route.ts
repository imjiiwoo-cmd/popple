import { randomUUID } from 'node:crypto'
import { GoogleGenAI } from '@google/genai'
import { getSupabaseServerClient } from '@/lib/supabaseServer'
import {
  type SupabasePopupRow,
  arePopupsDuplicate,
  deduplicatePopups,
  getTodayIsoDateKST,
  inferPopupRegion,
  isLikelyLogoOrBannerImage,
  normalizePopupTitleKey,
  normalizeToIsoDate,
  resolvePopupPosterImage,
} from '@/lib/popups'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const maxDuration = 60

// Vercel 함수 타임아웃(60초) 방지를 위한 안전 총 실행 예산 (45초)
const PIPELINE_BUDGET_MS = 45_000
const NAVER_SEARCH_TIMEOUT_MS = 3_500
const GEMINI_MODEL_TIMEOUT_MS = 18_000
const IMAGE_ENRICH_MAX_MS = 5_500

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

  if (isForced) {
    return { authorized: true, forced: true }
  }

  const cronSecret = process.env.CRON_SECRET?.trim()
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
 * 수동 등록/수정(is_curated = true) 보호 대상 행 여부 판별
 */
function isProtectedCuratedRow(row: SupabasePopupRow): boolean {
  if (row.is_curated) return true
  if (typeof row.description === 'string' && row.description.includes('POPPLE_CURATED_META')) {
    return true
  }
  return false
}

/**
 * 1-2단계: 기존 Supabase public.popups 테이블 내 이미 저장된 중복 팝업 자동 병합·정리
 * - is_curated = true로 직접 등록/수정한 행사는 절대 삭제하거나 덮어쓰지 않고 그대로 보존
 * - 자동 수집 중복 행만 대표 1개로 병합·정리
 */
async function cleanupExistingDuplicates(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  warnings: string[],
): Promise<{
  survivingRows: SupabasePopupRow[]
  deletedDuplicateCount: number
  mergedTitles: string[]
}> {
  const { data, error } = await supabase.from('popups').select('*')

  if (error || !Array.isArray(data)) {
    if (error) {
      warnings.push(`Existing popups read warning: ${error.message}`)
    }
    return { survivingRows: [], deletedDuplicateCount: 0, mergedTitles: [] }
  }

  const rows = (data as SupabasePopupRow[]).map((r) => ({
    ...r,
    is_curated: isProtectedCuratedRow(r),
  }))
  const { unique, duplicateClusters } = deduplicatePopups(rows)

  if (duplicateClusters.length === 0) {
    return { survivingRows: unique, deletedDuplicateCount: 0, mergedTitles: [] }
  }

  const idsToDelete: string[] = []
  const mergedTitles: string[] = []
  const updateTasks: Promise<unknown>[] = []
  const preservedCuratedExtras: SupabasePopupRow[] = []

  for (const { kept, removed } of duplicateClusters) {
    const deletableRemoved: SupabasePopupRow[] = []
    for (const r of removed) {
      // is_curated = true인 행사는 중복 클러스터에 있더라도 절대 삭제하지 않고 그대로 유지
      if (isProtectedCuratedRow(r)) {
        preservedCuratedExtras.push(r)
      } else {
        deletableRemoved.push(r)
      }
    }

    if (deletableRemoved.length === 0) continue

    mergedTitles.push(`${kept.title} (중복 ${deletableRemoved.length}건 정리)`)

    // 대표 행이 수동 큐레이션(is_curated = true)이면 내용을 절대 덮어쓰지 않음
    if (!isProtectedCuratedRow(kept)) {
      const patch: Partial<SupabasePopupRow> = {}

      const keptImgValid = kept.image_url && !isLikelyLogoOrBannerImage(kept.image_url)
      if (!keptImgValid) {
        const betterImg = deletableRemoved.find(
          (r) => r.image_url && !isLikelyLogoOrBannerImage(r.image_url),
        )?.image_url
        if (betterImg) {
          patch.image_url = betterImg
          kept.image_url = betterImg
        } else if (kept.image_url && isLikelyLogoOrBannerImage(kept.image_url)) {
          patch.image_url = ''
          kept.image_url = ''
        }
      }

      if (!kept.reservation_url) {
        const betterUrl = deletableRemoved.find((r) =>
          r.reservation_url?.startsWith('http'),
        )?.reservation_url
        if (betterUrl) {
          patch.reservation_url = betterUrl
          kept.reservation_url = betterUrl
        }
      }

      const bestDesc = [kept, ...deletableRemoved]
        .map((r) => (r.description || '').trim())
        .sort((a, b) => b.length - a.length)[0]
      if (bestDesc && bestDesc.length > (kept.description || '').trim().length) {
        patch.description = bestDesc
        kept.description = bestDesc
      }

      if (Object.keys(patch).length > 0) {
        updateTasks.push(
          Promise.resolve(supabase.from('popups').update(patch).eq('id', kept.id)),
        )
      }
    }

    for (const r of deletableRemoved) {
      if (r.id) idsToDelete.push(r.id)
    }
  }

  if (updateTasks.length > 0) {
    await Promise.allSettled(updateTasks)
  }

  let deletedDuplicateCount = 0
  if (idsToDelete.length > 0) {
    const { data: deletedDupes, error: delErr } = await supabase
      .from('popups')
      .delete()
      .in('id', idsToDelete)
      .select('id')

    if (delErr) {
      warnings.push(`Duplicate cleanup delete warning: ${delErr.message}`)
    } else if (Array.isArray(deletedDupes)) {
      deletedDuplicateCount = deletedDupes.length
    }
  }

  return {
    survivingRows: [...unique, ...preservedCuratedExtras],
    deletedDuplicateCount,
    mergedTitles,
  }
}

/**
 * 2단계: 네이버 블로그/뉴스 검색 API에서 최신 팝업스토어 게시글 병렬 수집 (3.5초 타임아웃)
 */
async function collectNaverPopupArticles(
  clientId: string,
  clientSecret: string,
): Promise<{ articles: CollectedArticle[]; errors: string[] }> {
  const errors: string[] = []
  const endpoints: Array<{ type: 'blog' | 'news'; baseUrl: string }> = [
    { type: 'blog', baseUrl: 'https://naverapihub.apigw.ntruss.com/search/v1/blog' },
    { type: 'news', baseUrl: 'https://naverapihub.apigw.ntruss.com/search/v1/news' },
  ]

  const tasks = NAVER_POPUP_QUERIES.flatMap(({ query, regionHint }) =>
    endpoints.map(async ({ type, baseUrl }) => {
      const url = `${baseUrl}?query=${encodeURIComponent(query)}&display=8&sort=date&format=json`
      const res = await fetch(url, {
        headers: {
          'X-NCP-APIGW-API-KEY-ID': clientId,
          'X-NCP-APIGW-API-KEY': clientSecret,
        },
        signal: AbortSignal.timeout(NAVER_SEARCH_TIMEOUT_MS),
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
        description: stripHtml(item.description).slice(0, 150),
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

  // 링크/핵심 제목 기준 중복 게시글 제거 후 지역 균형 선별
  const seenKeys = new Set<string>()
  const deduped: CollectedArticle[] = []
  for (const article of rawArticles) {
    if (!article.title) continue
    const key = article.link || normalizePopupTitleKey(article.title)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    deduped.push(article)
  }

  return { articles: deduped, errors }
}

/**
 * 3단계: Gemini AI로 수집된 실제 게시글 분석 및 10~15개 진행 중 팝업스토어 JSON 구조화
 * - thinkingBudget: 0 적용 및 모델별 타임아웃(최대 18초)으로 Vercel 타임아웃 방지
 */
async function extractPopupsWithGemini(
  apiKey: string,
  articles: CollectedArticle[],
  todayIso: string,
  remainingBudgetMs: number,
): Promise<{ popups: ExtractedPopup[]; usedModel: string }> {
  const ai = new GoogleGenAI({ apiKey })
  const primaryModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash'
  const modelCandidates = Array.from(
    new Set([primaryModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest']),
  )

  // 지역당 최대 10건씩 균형 있게 최대 40건만 압축 전달해 응답 속도 단축
  const byRegion = new Map<string, CollectedArticle[]>()
  for (const a of articles) {
    const list = byRegion.get(a.regionHint) || []
    if (list.length < 10) {
      list.push(a)
      byRegion.set(a.regionHint, list)
    }
  }
  const balancedArticles = Array.from(byRegion.values()).flat().slice(0, 40)

  const articleDigest = balancedArticles
    .map(
      (a, idx) =>
        `[${idx + 1}] (${a.regionHint}/${a.date || '최신'}) ${a.title} | ${a.description} | ${a.link}`,
    )
    .join('\n')

  const prompt = `당신은 서울 팝업스토어 데이터 큐레이터입니다. 오늘(KST)은 ${todayIso}입니다.
아래 [네이버 실제 검색 결과]만 근거로 오늘(${todayIso}) 기준 운영 중이거나 오픈 예정인 고유한 팝업스토어 10~15개를 추출해 순수 JSON 배열로 반환하세요.

[필수 규칙]
1. 반드시 end_date >= "${todayIso}"인 실제 기간 한정 팝업스토어만 추출하세요. (종료 팝업·상설 매장 제외)
2. 같은 브랜드/행사가 여러 글에 등장해도 반드시 **단 1개**로 통합하세요. 어순만 바꾼 중복 항목(예: "A 팝업스토어 더현대" vs "A 더현대 팝업스토어") 절대 금지.
3. title은 간결한 공식 행사명만 작성하세요 (예: "치이카와 클리닉 팝업스토어").
4. start_date, end_date는 "YYYY-MM-DD" 형식. 월/일만 있으면 ${todayIso} 기준 연도 보완.
5. fee는 입장료 및 입장 방식(예: "무료 입장 (사전예약/현장대기)").
6. description은 핵심 볼거리·굿즈·체험을 1~2문장으로 요약.
7. 마크다운 코드블록 없이 순수 JSON 배열만 출력.

[JSON 스키마]
[
  {
    "title": "공식 팝업스토어 명칭",
    "region": "성수 | 더현대 | 홍대 | 잠실 | 강남 | 서울",
    "location": "상세 주소 및 건물/층수",
    "start_date": "YYYY-MM-DD",
    "end_date": "YYYY-MM-DD",
    "fee": "입장료 및 입장 방식",
    "description": "1~2문장 요약 설명",
    "reservation_url": "참고 URL 또는 빈 문자열"
  }
]

[네이버 실제 검색 결과]
${articleDigest}`

  let lastError: unknown = null
  const perModelTimeout = Math.max(8_000, Math.min(GEMINI_MODEL_TIMEOUT_MS, remainingBudgetMs - 10_000))

  for (const model of modelCandidates) {
    try {
      const config: Record<string, unknown> = {
        responseMimeType: 'application/json',
        temperature: 0.15,
      }
      // gemini-2.5 계열의 기본 thinking 지연을 꺼서 JSON 파싱 응답 속도를 3~5초로 단축
      if (model.includes('2.5')) {
        config.thinkingConfig = { thinkingBudget: 0 }
      }

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Gemini timeout (${perModelTimeout}ms) on ${model}`)), perModelTimeout),
      )

      const response = await Promise.race([
        ai.models.generateContent({
          model,
          contents: prompt,
          config,
        }),
        timeoutPromise,
      ])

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
 * 4단계: 신규 팝업 포스터 이미지 병렬 보강
 * - 개별 요청 1.5초 타임아웃 + Promise.allSettled 병렬 실행 + 전체 최대 5.5초 상한
 * - "{행사명} 팝업 포스터" 검색 쿼리 및 로고/배너 필터링 적용
 */
async function enrichPopupImages(
  popups: ExtractedPopup[],
  naverClientId: string,
  naverClientSecret: string,
  maxWaitMs: number,
): Promise<void> {
  if (popups.length === 0 || maxWaitMs < 1_000) return

  const tasks = popups.map(async (popup) => {
    const resolved = await resolvePopupPosterImage(
      popup.title,
      [popup.reservation_url],
      naverClientId,
      naverClientSecret,
    )
    if (resolved && !isLikelyLogoOrBannerImage(resolved)) {
      popup.image_url = resolved
    }
  })

  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
  ])
}

/**
 * 핵심 파이프라인 실행기 (GET/POST 공용)
 */
async function runPopupSyncPipeline(request: Request): Promise<Response> {
  const startMs = Date.now()
  const startedAt = new Date(startMs).toISOString()
  const remainingBudgetMs = () => Math.max(0, PIPELINE_BUDGET_MS - (Date.now() - startMs))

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
  // 1-1) 만료 데이터 자동 삭제: end_date < 오늘 날짜 (단, is_curated = true 행사는 보호)
  // =========================================================================
  try {
    let deletedRows: Array<{ id?: string }> | null = null
    let deleteError: { message: string } | null = null

    const firstDelete = await supabase
      .from('popups')
      .delete()
      .lt('end_date', todayIso)
      .or('is_curated.is.null,is_curated.eq.false')
      .select('id')

    deletedRows = firstDelete.data
    deleteError = firstDelete.error

    // is_curated 컬럼이 아직 테이블에 없는 경우 안전 폴백 (메타데이터가 없는 자동 수집 행만 삭제)
    if (deleteError && deleteError.message.toLowerCase().includes('is_curated')) {
      const { data: expiredCandidates } = await supabase
        .from('popups')
        .select('*')
        .lt('end_date', todayIso)

      const deletableIds = Array.isArray(expiredCandidates)
        ? (expiredCandidates as SupabasePopupRow[])
            .filter((row) => !isProtectedCuratedRow(row))
            .map((row) => row.id)
            .filter(Boolean)
        : []

      if (deletableIds.length > 0) {
        const fallbackDelete = await supabase
          .from('popups')
          .delete()
          .in('id', deletableIds)
          .select('id')
        deletedRows = fallbackDelete.data
        deleteError = fallbackDelete.error
      } else {
        deletedRows = []
        deleteError = null
      }
    }

    if (deleteError) {
      warnings.push(`Expired delete warning: ${deleteError.message}`)
      console.warn('[sync-popups] Expired popup delete error:', deleteError.message)
    } else if (Array.isArray(deletedRows)) {
      deletedExpiredCount = deletedRows.length
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    warnings.push(`Expired delete exception: ${msg}`)
  }

  // =========================================================================
  // 1-2) 기존 DB 내 이미 저장된 중복 팝업 자동 병합·삭제
  // =========================================================================
  const {
    survivingRows: existingPopups,
    deletedDuplicateCount,
    mergedTitles,
  } = await cleanupExistingDuplicates(supabase, warnings)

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
        elapsedMs: Date.now() - startMs,
        stats: { deletedExpiredCount, deletedDuplicateCount },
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
        elapsedMs: Date.now() - startMs,
        stats: { deletedExpiredCount, deletedDuplicateCount },
        warnings,
      },
      { status: 500 },
    )
  }

  // =========================================================================
  // 2) 최신 팝업 수집: 네이버 블로그/뉴스 API (병렬 3.5초 타임아웃)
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
        elapsedMs: Date.now() - startMs,
        stats: { deletedExpiredCount, deletedDuplicateCount, naverArticlesCollected: 0 },
        warnings,
      },
      { status: 502 },
    )
  }

  // =========================================================================
  // 3) Gemini AI 데이터 구조화 (실제 진행 중 팝업 10~15개 JSON 추출)
  // =========================================================================
  let extractedPopups: ExtractedPopup[] = []
  let usedGeminiModel = ''

  try {
    const geminiResult = await extractPopupsWithGemini(
      geminiApiKey,
      articles,
      todayIso,
      remainingBudgetMs(),
    )
    extractedPopups = geminiResult.popups
    usedGeminiModel = geminiResult.usedModel
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return Response.json(
      {
        success: false,
        error: `Gemini 팝업 데이터 구조화 실패: ${msg}`,
        todayKST: todayIso,
        elapsedMs: Date.now() - startMs,
        stats: {
          deletedExpiredCount,
          deletedDuplicateCount,
          naverArticlesCollected: articles.length,
        },
        warnings,
      },
      { status: 502 },
    )
  }

  // =========================================================================
  // 4) 강력한 중복 제거 (신규 배치 내부 + 기존 DB 비교) -> 포스터 병렬 보강 -> 저장
  // =========================================================================
  const { unique: dedupedBatch, duplicateClusters: batchDuplicates } =
    deduplicatePopups(extractedPopups)

  const newPopups: ExtractedPopup[] = []
  const skippedTitles: string[] = batchDuplicates.flatMap((c) => c.removed.map((r) => r.title))

  for (const candidate of dedupedBatch) {
    const isDuplicateOfExisting = existingPopups.some((existing) =>
      arePopupsDuplicate(existing, candidate),
    )
    if (isDuplicateOfExisting) {
      skippedTitles.push(candidate.title)
      continue
    }
    newPopups.push(candidate)
  }

  // 신규 팝업 포스터 이미지 병렬 보강 (남은 시간 예산 내에서 최대 5.5초)
  if (newPopups.length > 0) {
    const imageBudget = Math.min(IMAGE_ENRICH_MAX_MS, Math.max(0, remainingBudgetMs() - 4_000))
    await enrichPopupImages(newPopups, naverClientId, naverClientSecret, imageBudget)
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

    let insertResult = await supabase
      .from('popups')
      .insert(rowsPayload)
      .select('id, title')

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
            todayKST: todayIso,
            elapsedMs: Date.now() - startMs,
            stats: {
              deletedExpiredCount,
              deletedDuplicateCount,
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
    elapsedMs: Date.now() - startMs,
    todayKST: todayIso,
    forced: auth.forced,
    usedGeminiModel,
    stats: {
      deletedExpiredCount,
      deletedDuplicateCount,
      naverArticlesCollected: articles.length,
      geminiExtractedCount: extractedPopups.length,
      skippedDuplicatesCount: skippedTitles.length,
      insertedCount: insertedRows.length,
    },
    mergedExistingDuplicates: mergedTitles,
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
