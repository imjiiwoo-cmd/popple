import { type PoppleEvent, sortPopupsVisualFirst } from '@/lib/events'
import { PRESET_POPUPS } from '@/lib/constants/events'
import { getSupabaseServerClient } from '@/lib/supabaseServer'

export interface PopupItem extends PoppleEvent {
  region: '성수' | '더현대' | '홍대' | '강남' | '잠실' | string
  fee?: string
  reservationUrl?: string
  officialQuery?: string
  createdAt?: string
}

export interface SupabasePopupRow {
  id: string
  title: string
  region: string | null
  location: string | null
  start_date: string | null
  end_date: string | null
  fee: string | null
  description: string | null
  image_url: string | null
  reservation_url: string | null
  created_at?: string | null
}

/**
 * 한국 표준시(KST) 기준 오늘 날짜를 YYYY-MM-DD 형식으로 반환
 */
export function getTodayIsoDateKST(): string {
  const now = new Date()
  const formatter = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = formatter.formatToParts(now)
  const yyyy = parts.find((p) => p.type === 'year')?.value || String(now.getFullYear())
  const mm = parts.find((p) => p.type === 'month')?.value || String(now.getMonth() + 1).padStart(2, '0')
  const dd = parts.find((p) => p.type === 'day')?.value || String(now.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * 날짜 문자열을 YYYY-MM-DD 형식으로 정규화 (유효하지 않으면 빈 문자열)
 */
export function normalizeToIsoDate(raw?: string | null): string {
  if (!raw) return ''
  const trimmed = String(raw).trim()
  const isoMatch = trimmed.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/)
  if (isoMatch) {
    const yyyy = isoMatch[1]
    const mm = isoMatch[2].padStart(2, '0')
    const dd = isoMatch[3].padStart(2, '0')
    const monthNum = Number(mm)
    const dayNum = Number(dd)
    if (monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      return `${yyyy}-${mm}-${dd}`
    }
  }
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length === 8) {
    const yyyy = digits.slice(0, 4)
    const mm = digits.slice(4, 6)
    const dd = digits.slice(6, 8)
    const monthNum = Number(mm)
    const dayNum = Number(dd)
    if (monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      return `${yyyy}-${mm}-${dd}`
    }
  }
  return ''
}

/**
 * YYYY-MM-DD 또는 YYYYMMDD를 YYYYMMDD로 정규화
 */
export function toCompactYmd(raw?: string | null): string {
  const iso = normalizeToIsoDate(raw)
  return iso ? iso.replace(/-/g, '') : ''
}

/**
 * 팝업 지역 추론
 */
export function inferPopupRegion(location?: string | null, title?: string | null): string {
  const text = `${location || ''} ${title || ''}`
  if (text.includes('성수') || text.includes('성동구')) return '성수'
  if (text.includes('더현대') || text.includes('여의도')) return '더현대'
  if (text.includes('홍대') || text.includes('마포구') || text.includes('연남') || text.includes('합정')) return '홍대'
  if (text.includes('잠실') || text.includes('송파구') || text.includes('롯데월드')) return '잠실'
  if (text.includes('강남') || text.includes('압구정') || text.includes('도산') || text.includes('코엑스')) return '강남'
  return '서울'
}

/**
 * 시작일~종료일을 UI 표시용 문자열로 포맷 (예: 2026. 12. 01 ~ 12. 15 (D-13))
 */
export function formatPopupDisplayDate(
  startIso?: string | null,
  endIso?: string | null,
  todayIso?: string,
): string {
  const s = normalizeToIsoDate(startIso)
  const e = normalizeToIsoDate(endIso)
  const baseToday = todayIso || getTodayIsoDateKST()

  let suffix = ''
  if (e) {
    const endMs = new Date(`${e}T00:00:00+09:00`).getTime()
    const todayMs = new Date(`${baseToday}T00:00:00+09:00`).getTime()
    const diffDays = Math.ceil((endMs - todayMs) / (1000 * 60 * 60 * 24))
    if (diffDays === 0) {
      suffix = ' (오늘 마감)'
    } else if (diffDays > 0 && diffDays <= 30) {
      suffix = ` (D-${diffDays})`
    } else if (diffDays > 30) {
      suffix = ' (진행 중)'
    }
  }

  if (s && e) {
    const [sy, sm, sd] = s.split('-')
    const [ey, em, ed] = e.split('-')
    if (sy === ey) {
      return `${sy}. ${sm}. ${sd} ~ ${em}. ${ed}${suffix}`
    }
    return `${sy}. ${sm}. ${sd} ~ ${ey}. ${em}. ${ed}${suffix}`
  }
  if (e) {
    const [ey, em, ed] = e.split('-')
    return `~ ${ey}. ${em}. ${ed}${suffix}`
  }
  if (s) {
    const [sy, sm, sd] = s.split('-')
    return `${sy}. ${sm}. ${sd} ~`
  }
  return '일정 확인 필요'
}

/**
 * 팝업 제목·지역·입장방식 기반 기본 해시태그 생성
 */
function buildPopupTags(region: string, title: string, fee?: string | null): string[] {
  const tags = new Set<string>()
  if (region) tags.add(`#${region}팝업`)
  tags.add('#팝업스토어')
  if (fee && fee.includes('사전')) tags.add('#사전예약')
  else if (fee && fee.includes('무료')) tags.add('#무료입장')
  if (title.includes('굿즈') || title.includes('캐릭터') || title.includes('피규어')) {
    tags.add('#한정굿즈')
  } else if (title.includes('뷰티') || title.includes('향수') || title.includes('코스메틱')) {
    tags.add('#뷰티팝업')
  } else {
    tags.add('#핫플레이스')
  }
  return Array.from(tags).slice(0, 4)
}

/**
 * Supabase public.popups 행을 프론트엔드/API 공용 PopupItem으로 변환
 */
export function mapSupabasePopupToItem(row: SupabasePopupRow, todayIso?: string): PopupItem {
  const region = (row.region || '').trim() || inferPopupRegion(row.location, row.title)
  const startDate = toCompactYmd(row.start_date)
  const endDate = toCompactYmd(row.end_date)
  const fee = (row.fee || '').trim() || '무료 입장'
  const imageUrl = (row.image_url || '').trim()
  const reservationUrl = (row.reservation_url || '').trim()

  return {
    id: String(row.id),
    title: row.title,
    region,
    location: (row.location || '').trim() || `[${region}] 서울 팝업스토어`,
    date: formatPopupDisplayDate(row.start_date, row.end_date, todayIso),
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    fee,
    price: fee,
    description: (row.description || '').trim() || `${row.title} 팝업스토어`,
    imageUrl,
    poster: imageUrl,
    reservationUrl: reservationUrl || undefined,
    websiteUrl:
      reservationUrl ||
      `https://m.search.naver.com/search.naver?query=${encodeURIComponent(`${row.title} 팝업스토어`)}`,
    tags: buildPopupTags(region, row.title, fee),
    category: '팝업스토어',
    createdAt: row.created_at || undefined,
  }
}

/**
 * 지역 필터 적용
 */
export function filterPopupsByRegion(items: PopupItem[], regionParam?: string): PopupItem[] {
  if (!regionParam || regionParam === '전체' || regionParam === 'all' || regionParam === '전체 지역') {
    return items
  }
  const normalized = regionParam.trim().toLowerCase()
  return items.filter((p) => {
    if ((p.region || '').trim().toLowerCase() === normalized) return true
    const combined = `${p.title} ${p.location} ${(p.tags || []).join(' ')}`.toLowerCase()
    if (normalized === '더현대') {
      return combined.includes('더현대') || combined.includes('여의도')
    }
    if (normalized === '서울') {
      return (
        combined.includes('서울') ||
        ['성수', '더현대', '홍대', '강남', '잠실'].includes(p.region)
      )
    }
    return combined.includes(normalized)
  })
}

/**
 * 정적 프리셋을 PopupItem[]으로 변환 (Supabase 테이블이 비어있을 때만 보조용으로 사용)
 */
export function getPresetPopupItems(): PopupItem[] {
  return PRESET_POPUPS.map((p) => ({
    ...p,
    region: inferPopupRegion(p.location, p.title),
    fee: p.price || '무료 입장',
    reservationUrl: p.websiteUrl,
  }))
}

/**
 * Supabase public.popups 테이블에서 진행 중 팝업 목록 조회
 * - 테이블에 데이터가 있으면 Supabase 데이터만 반환
 * - 테이블이 비어있거나 조회 불가할 때만 기존 정적 프리셋을 보조용으로 반환
 */
export async function fetchPopupsFromSupabase(regionParam?: string): Promise<{
  popups: PopupItem[]
  allCount: number
  source: 'supabase' | 'preset'
}> {
  const todayIso = getTodayIsoDateKST()

  try {
    const supabase = getSupabaseServerClient()
    const { data, error } = await supabase
      .from('popups')
      .select(
        'id, title, region, location, start_date, end_date, fee, description, image_url, reservation_url, created_at',
      )
      .gte('end_date', todayIso)
      .order('end_date', { ascending: true })
      .order('created_at', { ascending: false })

    if (!error && Array.isArray(data) && data.length > 0) {
      const mapped = data.map((row) => mapSupabasePopupToItem(row as SupabasePopupRow, todayIso))
      const filtered = filterPopupsByRegion(mapped, regionParam)
      return {
        popups: sortPopupsVisualFirst(filtered),
        allCount: mapped.length,
        source: 'supabase',
      }
    }

    if (error) {
      console.warn('[popple-popups] Supabase public.popups query failed, falling back to preset:', error.message)
    }
  } catch (err) {
    console.warn('[popple-popups] Unexpected Supabase query error, falling back to preset:', err)
  }

  // 보조용 폴백: Supabase public.popups 테이블이 비어있을 때만 정적 프리셋 사용
  const presetItems = getPresetPopupItems()
  const filteredPreset = filterPopupsByRegion(presetItems, regionParam)
  return {
    popups: sortPopupsVisualFirst(filteredPreset),
    allCount: presetItems.length,
    source: 'preset',
  }
}

/**
 * AI 추천(/api/recommend) 등 서버 내부 모듈용 팝업 목록 조회
 */
export async function getCuratedPopups(regionParam?: string): Promise<PopupItem[]> {
  const { popups } = await fetchPopupsFromSupabase(regionParam)
  return popups
}

// -------------------------------------------------------------
// [이미지 포스터 해석기: 1순위 og:image / 2순위 네이버 이미지 검색 API]
// -------------------------------------------------------------
export async function extractOgImage(url: string): Promise<string | null> {
  if (!url || !url.startsWith('http')) return null

  if (
    url.includes('search.naver.com') ||
    url.includes('google.com') ||
    url.includes('m.booking.naver.com/search')
  ) {
    return null
  }

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      signal: AbortSignal.timeout(2000),
      redirect: 'follow',
    })

    if (!res.ok) return null
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('text/html')) return null

    const html = await res.text()
    const match =
      html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i) ||
      html.match(/<meta[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i)

    if (match && match[1]) {
      let img = match[1].trim()
      if (img.startsWith('//')) img = 'https:' + img
      else if (img.startsWith('/')) {
        const parsedUrl = new URL(url)
        img = `${parsedUrl.origin}${img}`
      }
      if (
        img.startsWith('http') &&
        !img.includes('blank.gif') &&
        !img.includes('favicon') &&
        !img.includes('1x1') &&
        !img.includes('snippet_') &&
        !img.includes('share_default') &&
        !img.includes('og_default') &&
        !img.includes('no_image') &&
        !img.includes('blog_default')
      ) {
        return img
      }
    }
  } catch {
    // 타임아웃 또는 네트워크 오류 시 null
  }
  return null
}

export async function fetchNaverSearchImage(
  query: string,
  clientId: string,
  clientSecret: string,
): Promise<string | null> {
  try {
    const url = `https://naverapihub.apigw.ntruss.com/search/v1/image?query=${encodeURIComponent(query)}&display=3&sort=sim&format=json`
    const res = await fetch(url, {
      headers: {
        'X-NCP-APIGW-API-KEY-ID': clientId,
        'X-NCP-APIGW-API-KEY': clientSecret,
      },
      signal: AbortSignal.timeout(2000),
    })

    if (res.ok) {
      const data = await res.json()
      if (Array.isArray(data.items) && data.items.length > 0) {
        for (const item of data.items) {
          const img = item.link || item.thumbnail
          if (img && typeof img === 'string' && img.startsWith('http') && !img.endsWith('.svg')) {
            return img
          }
        }
      }
    }
  } catch {
    // 타임아웃 또는 오류 시 null
  }
  return null
}

export async function resolvePopupPosterImage(
  title: string,
  urls: (string | undefined)[],
  clientId?: string,
  clientSecret?: string,
  imageQuery?: string,
): Promise<string> {
  for (const url of urls) {
    if (!url || !url.startsWith('http')) continue
    const ogImg = await extractOgImage(url)
    if (ogImg) return ogImg
  }

  if (clientId && clientSecret) {
    const cleanTitle = title.replace(/\([^)]*\)/g, '').trim()
    const queries = Array.from(
      new Set([imageQuery, `${cleanTitle} 포스터`, cleanTitle].filter((q): q is string => Boolean(q?.trim()))),
    )
    for (const q of queries) {
      const naverImg = await fetchNaverSearchImage(q, clientId, clientSecret)
      if (naverImg) return naverImg
    }
  }

  return ''
}
