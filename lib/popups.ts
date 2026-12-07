import { randomUUID } from 'node:crypto'
import { type PoppleEvent, sortPopupsVisualFirst } from '@/lib/events'
import { PRESET_POPUPS } from '@/lib/constants/events'
import { getSupabaseServerClient } from '@/lib/supabaseServer'

export interface PopupItem extends PoppleEvent {
  region: '성수' | '더현대' | '홍대' | '강남' | '잠실' | '기타' | string
  fee?: string
  hours?: string
  posterUrl?: string
  summary?: string
  detailContent?: string
  reservationUrl?: string
  officialQuery?: string
  isCurated?: boolean
  createdAt?: string
}

export interface SupabasePopupRow {
  id: string
  title: string
  region: string | null
  location: string | null
  start_date: string | null
  end_date: string | null
  hours?: string | null
  fee: string | null
  poster_url?: string | null
  image_url: string | null
  summary?: string | null
  description: string | null
  detail_content?: string | null
  reservation_url: string | null
  is_curated?: boolean | null
  created_at?: string | null
}

export interface DeduplicatablePopup {
  title: string
  region?: string | null
  location?: string | null
  start_date?: string | null
  end_date?: string | null
  startDate?: string | null
  endDate?: string | null
  hours?: string | null
  fee?: string | null
  price?: string | null
  summary?: string | null
  description?: string | null
  detail_content?: string | null
  detailContent?: string | null
  poster_url?: string | null
  posterUrl?: string | null
  image_url?: string | null
  imageUrl?: string | null
  reservation_url?: string | null
  reservationUrl?: string | null
  is_curated?: boolean | null
  isCurated?: boolean | null
}

// -------------------------------------------------------------
// [중복 판별 및 정규화 유틸리티]
// -------------------------------------------------------------
const POPUP_TITLE_STOPWORDS = [
  '팝업스토어',
  '팝업스토',
  '팝업샵',
  '팝업존',
  '팝업카페',
  '팝업행사',
  '팝업전시',
  '팝업',
  '스토어',
  '플래그십',
  '더현대서울',
  '더현대',
  '현대백화점',
  '롯데월드몰',
  '롯데월드타워',
  '롯데백화점',
  '신세계백화점',
  '코엑스',
  '성수동',
  '성수점',
  '성수',
  '홍대입구',
  '홍대점',
  '홍대',
  '잠실점',
  '잠실',
  '여의도',
  '강남점',
  '강남',
  '압구정',
  '서울',
  '공식',
  '단독',
  '특별전',
  '특별',
  '한정',
  '오픈',
  '개최',
  '진행',
  '기념',
  '체험',
  '이벤트',
  '전시',
  'popupstore',
  'popup',
  'store',
  'official',
  'seoul',
  'seongsu',
  'thehyundai',
  'hongdae',
  'jamsil',
]

// 긴 불용어부터 매칭되도록 길이 내림차순 정렬
const SORTED_STOPWORDS = [...POPUP_TITLE_STOPWORDS].sort((a, b) => b.length - a.length)

/**
 * 제목에서 공백, 특수문자, 공통 접미사('팝업스토어', '팝업', '스토어', '더현대', '성수' 등)를 제거하고
 * 남은 핵심 토큰을 정렬해 어순이 달라도 동일한 정규화 키(normalizedTitle)를 생성
 * 예: "치이카와 클리닉 팝업스토어 더현대 서울" === "치이카와 클리닉 더현대 서울 팝업스토어" -> "치이카와클리닉"
 */
export function normalizePopupTitleKey(title?: string | null): string {
  if (!title) return ''
  let text = String(title)
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ') // [성수], [더현대] 등 대괄호 지역 프리픽스 제거
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  // 공통 접미사/지역 키워드 제거
  for (const word of SORTED_STOPWORDS) {
    text = text.replaceAll(word, ' ')
  }

  const rawTokens = text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)

  // 연도(2024~2029) 외의 핵심 토큰이 있으면 연도도 노이즈로 제거
  const nonYearTokens = rawTokens.filter((t) => !/^202[4-9]$/.test(t))
  const coreTokens = nonYearTokens.length > 0 ? nonYearTokens : rawTokens

  if (coreTokens.length === 0) {
    // 모든 토큰이 불용어였던 극단 케이스는 특수문자/공백만 제거한 원문 반환
    return String(title)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
  }

  // 어순 차이("A B" vs "B A") 무시를 위해 중복 토큰 제거 후 정렬 결합
  return Array.from(new Set(coreTokens)).sort().join('')
}

/**
 * 두 정규화 문자열의 2-gram Dice 유사도(0~1) 계산
 */
function bigramDiceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0

  const bigramsA = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2)
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1)
  }

  let intersection = 0
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2)
    const count = bigramsA.get(bg) || 0
    if (count > 0) {
      intersection++
      bigramsA.set(bg, count - 1)
    }
  }

  return (2 * intersection) / (a.length - 1 + (b.length - 1))
}

function getPopupStartIso(p: DeduplicatablePopup): string {
  return normalizeToIsoDate(p.start_date || p.startDate)
}

function getPopupRegionKey(p: DeduplicatablePopup): string {
  return ((p.region || '').trim() || inferPopupRegion(p.location, p.title)).toLowerCase()
}

function areStartDatesClose(dateA: string, dateB: string, maxDiffDays = 7): boolean {
  if (!dateA || !dateB) return false
  const msA = new Date(`${dateA}T00:00:00+09:00`).getTime()
  const msB = new Date(`${dateB}T00:00:00+09:00`).getTime()
  if (Number.isNaN(msA) || Number.isNaN(msB)) return false
  return Math.abs(msA - msB) <= maxDiffDays * 86400000
}

function hasSimilarLocation(locA?: string | null, locB?: string | null): boolean {
  if (!locA || !locB) return false
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !['서울', '서울특별시', '팝업', '팝업스토어', '지하'].includes(t))

  const tokensA = clean(locA)
  const tokensB = new Set(clean(locB))
  if (tokensA.length === 0 || tokensB.size === 0) return false

  let overlap = 0
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++
  }
  return overlap >= 2
}

/**
 * 두 팝업스토어가 동일 행사인지 판별
 * - 정규화 핵심 제목(normalizedTitle) 일치
 * - 포함 관계 + 장소/지역/시작일 유사
 * - 2-gram Dice 유사도 + 지역/장소/시작일 조합
 */
export function arePopupsDuplicate(a: DeduplicatablePopup, b: DeduplicatablePopup): boolean {
  const keyA = normalizePopupTitleKey(a.title)
  const keyB = normalizePopupTitleKey(b.title)

  if (!keyA || !keyB) return false

  // 1. 정규화 핵심 제목 완전 일치 (어순/공통 접미사만 다른 경우 100% 포착)
  if (keyA === keyB) return true

  const sameRegion = getPopupRegionKey(a) === getPopupRegionKey(b)
  const closeStart = areStartDatesClose(getPopupStartIso(a), getPopupStartIso(b), 7)
  const sameVenue = hasSimilarLocation(a.location, b.location)
  const sameContext = sameVenue || (sameRegion && closeStart)

  // 2. 핵심 제목 포함 관계 (예: "치이카와클리닉" vs "치이카와클리닉굿즈")
  const minLen = Math.min(keyA.length, keyB.length)
  const maxLen = Math.max(keyA.length, keyB.length)
  if (minLen >= 4 && (keyA.includes(keyB) || keyB.includes(keyA))) {
    if (sameContext || sameRegion || minLen / maxLen >= 0.72) {
      return true
    }
  }

  // 3. 바이그램 유사도 기반 판정
  const sim = bigramDiceSimilarity(keyA, keyB)
  if (sim >= 0.8) return true
  if (sim >= 0.58 && (sameContext || sameRegion)) return true

  return false
}

// -------------------------------------------------------------
// [로고/배너/아이콘 불량 이미지 필터링 유틸리티]
// -------------------------------------------------------------
const BAD_IMAGE_URL_PATTERNS = [
  'blank.gif',
  'favicon',
  '1x1',
  'snippet_',
  'share_default',
  'og_default',
  'no_image',
  'noimage',
  'blog_default',
  'placeholder',
  'logo',
  'icon',
  'symbol',
  'avatar',
  'profile',
  'watermark',
  'sprite',
  'button',
  'btn_',
  'ci_',
  'bi_',
  '/ci/',
  '/bi/',
  'banner_default',
  'header_',
  'footer_',
  'on_d',
  'on-d',
  '/ond/',
  'ond_logo',
  'ond.',
]

const BAD_IMAGE_TITLE_PATTERNS = [
  '로고',
  'logo',
  '아이콘',
  'icon',
  '심볼',
  'ci ',
  'bi ',
  'on d',
  'ond ',
  '배너',
  '명함',
  '약도',
  '지도',
]

/**
 * 일반 브랜드 로고/아이콘/배너 등 포스터로 부적합한 이미지 URL인지 판별
 * - 사용자가 직접 첨부한 Base64 이미지(data:image/...)는 항상 유효한 포스터로 허용
 */
export function isLikelyLogoOrBannerImage(url?: string | null, imageTitle?: string | null): boolean {
  if (!url || typeof url !== 'string') return true
  const trimmed = url.trim()
  if (trimmed.startsWith('data:image/')) return false
  if (!trimmed.startsWith('http')) return true

  const lowerUrl = trimmed.toLowerCase()
  if (lowerUrl.endsWith('.svg') || lowerUrl.endsWith('.ico') || lowerUrl.endsWith('.gif')) {
    return true
  }

  if (BAD_IMAGE_URL_PATTERNS.some((pattern) => lowerUrl.includes(pattern))) {
    return true
  }

  if (imageTitle) {
    const lowerTitle = imageTitle.toLowerCase()
    if (BAD_IMAGE_TITLE_PATTERNS.some((pattern) => lowerTitle.includes(pattern))) {
      return true
    }
  }

  return false
}

/**
 * 중복 팝업 중 가장 정보가 완전한 대표 항목을 선택하기 위한 품질 점수 계산
 * - 수동 등록/수정(is_curated = true) 항목은 최우선 보존(+1000점)
 */
export function scorePopupCompleteness(p: DeduplicatablePopup): number {
  let score = 0

  if (p.is_curated || p.isCurated) {
    score += 1000
  }

  const img = (p.poster_url || p.posterUrl || p.image_url || p.imageUrl || '').trim()
  if (img && !isLikelyLogoOrBannerImage(img)) {
    score += 45
  } else if (img) {
    score += 5
  }

  const detail = (p.detail_content || p.detailContent || '').trim()
  if (detail.length >= 20) score += 30

  const desc = (p.summary || p.description || '').trim()
  if (desc.length >= 30) score += 20
  else if (desc.length >= 12) score += 10

  const loc = (p.location || '').trim()
  if (/[구로길층]|b[1-3]/i.test(loc)) score += 15
  else if (loc.length >= 6) score += 7

  const url = (p.reservation_url || p.reservationUrl || '').trim()
  if (url.startsWith('http')) score += 10

  const start = normalizeToIsoDate(p.start_date || p.startDate)
  const end = normalizeToIsoDate(p.end_date || p.endDate)
  if (start && end) score += 10

  const fee = (p.fee || p.price || '').trim()
  if (fee.length >= 4) score += 5

  // 깔끔하고 과도하게 길지 않은 제목 선호
  const titleLen = (p.title || '').trim().length
  if (titleLen >= 6 && titleLen <= 32) score += 4

  return score
}

/**
 * 팝업 배열에서 중복 항목을 그룹화하고, 각 그룹에서 가장 완전한 대표 1개만 남김
 */
export function deduplicatePopups<T extends DeduplicatablePopup>(
  items: T[],
): {
  unique: T[]
  duplicateClusters: Array<{ kept: T; removed: T[] }>
} {
  const clusters: T[][] = []

  for (const item of items) {
    const matchedCluster = clusters.find((cluster) =>
      cluster.some((existing) => arePopupsDuplicate(existing, item)),
    )
    if (matchedCluster) {
      matchedCluster.push(item)
    } else {
      clusters.push([item])
    }
  }

  const unique: T[] = []
  const duplicateClusters: Array<{ kept: T; removed: T[] }> = []

  for (const cluster of clusters) {
    if (cluster.length === 1) {
      unique.push(cluster[0])
      continue
    }

    const sorted = [...cluster].sort(
      (a, b) => scorePopupCompleteness(b) - scorePopupCompleteness(a),
    )
    const [kept, ...removed] = sorted
    unique.push(kept)
    duplicateClusters.push({ kept, removed })
  }

  return { unique, duplicateClusters }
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

const CURATED_FALLBACK_DELIMITER = '\n\n---[POPPLE_CURATED_META]---\n'

interface CuratedMetaFallback {
  hours?: string
  detailContent?: string
  isCurated?: boolean
}

function unpackFallbackMeta(rawDescription?: string | null): {
  cleanDescription: string
  meta: CuratedMetaFallback | null
} {
  const text = (rawDescription || '').trim()
  const idx = text.indexOf(CURATED_FALLBACK_DELIMITER)
  if (idx === -1) {
    return { cleanDescription: text, meta: null }
  }
  const cleanDescription = text.slice(0, idx).trim()
  const jsonPart = text.slice(idx + CURATED_FALLBACK_DELIMITER.length).trim()
  try {
    const parsed = JSON.parse(jsonPart) as CuratedMetaFallback
    return { cleanDescription, meta: parsed }
  } catch {
    return { cleanDescription, meta: null }
  }
}

/**
 * Supabase public.popups 행을 프론트엔드/API 공용 PopupItem으로 변환
 */
export function mapSupabasePopupToItem(row: SupabasePopupRow, todayIso?: string): PopupItem {
  const region = (row.region || '').trim() || inferPopupRegion(row.location, row.title)
  const startDate = toCompactYmd(row.start_date)
  const endDate = toCompactYmd(row.end_date)
  const fee = (row.fee || '').trim() || '무료 입장'

  const { cleanDescription, meta } = unpackFallbackMeta(row.description)
  const isCurated = Boolean(row.is_curated || meta?.isCurated)

  const rawPoster = (row.poster_url || row.image_url || '').trim()
  // 직접 큐레이션한 행사는 사용자가 지정한 포스터 URL/Base64를 그대로 존중
  const imageUrl =
    isCurated && rawPoster
      ? rawPoster
      : isLikelyLogoOrBannerImage(rawPoster)
        ? ''
        : rawPoster

  const reservationUrl = (row.reservation_url || '').trim()
  const hours = (row.hours || meta?.hours || '').trim()
  const summary = (row.summary || '').trim() || cleanDescription || `${row.title} 팝업스토어`
  const detailContent = (row.detail_content || meta?.detailContent || '').trim()

  return {
    id: String(row.id),
    title: row.title,
    region,
    location: (row.location || '').trim() || `[${region}] 서울 팝업스토어`,
    date: formatPopupDisplayDate(row.start_date, row.end_date, todayIso),
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    hours: hours || undefined,
    operatingHours: hours || undefined,
    fee,
    price: fee,
    summary,
    description: summary,
    detailContent: detailContent || undefined,
    imageUrl,
    poster: imageUrl,
    posterUrl: imageUrl || undefined,
    reservationUrl: reservationUrl || undefined,
    websiteUrl:
      reservationUrl ||
      `https://m.search.naver.com/search.naver?query=${encodeURIComponent(`${row.title} 팝업스토어`)}`,
    tags: buildPopupTags(region, row.title, fee),
    category: '팝업스토어',
    isCurated,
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
 * - select('*')로 확장 컬럼(hours, poster_url, summary, detail_content, is_curated) 유무와 관계없이 안전 조회
 * - 직접 큐레이션한 행사(is_curated = true)를 최상단에 우선 노출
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
      .select('*')
      .gte('end_date', todayIso)
      .order('end_date', { ascending: true })
      .order('created_at', { ascending: false })

    if (!error && Array.isArray(data) && data.length > 0) {
      const mapped = data.map((row) => mapSupabasePopupToItem(row as SupabasePopupRow, todayIso))
      // 프론트엔드 노출 전 중복 팝업 최종 병합/제거 (isCurated 항목이 무조건 우선 보존됨)
      const { unique: deduped } = deduplicatePopups(mapped)
      const filtered = filterPopupsByRegion(deduped, regionParam)
      return {
        popups: sortPopupsVisualFirst(filtered),
        allCount: deduped.length,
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

export interface CuratedPopupInput {
  id?: string
  title: string
  region?: string
  location?: string
  start_date: string
  end_date: string
  hours?: string
  fee?: string
  poster_url?: string
  summary?: string
  detail_content?: string
  reservation_url?: string
}

const OPTIONAL_SCHEMA_COLUMNS = ['hours', 'poster_url', 'summary', 'detail_content', 'is_curated'] as const

function extractMissingColumnName(errorMessage: string): string | null {
  const msg = errorMessage || ''
  // PostgREST: Could not find the 'detail_content' column of 'popups' in the schema cache
  const postgrestMatch = msg.match(/Could not find the '([^']+)' column/i)
  if (postgrestMatch) return postgrestMatch[1]
  // Postgres: column "detail_content" of relation "popups" does not exist
  const pgMatch = msg.match(/column "([^"]+)" of relation/i)
  if (pgMatch) return pgMatch[1]
  return null
}

/**
 * 수동 팝업 등록(POST) 및 수정(PATCH)을 Supabase public.popups에 안전하게 저장
 * - 신규 확장 컬럼(hours, poster_url, summary, detail_content, is_curated)이 DB에 아직 없는 경우에도
 *   오류로 실패하지 않고 누락 컬럼을 자동 감지·폴백 저장합니다.
 */
export async function saveCuratedPopupToSupabase(
  input: CuratedPopupInput,
  mode: 'create' | 'edit',
): Promise<{
  popup: PopupItem
  schemaNotice?: string
}> {
  const todayIso = getTodayIsoDateKST()
  const supabase = getSupabaseServerClient()

  const title = input.title.trim()
  const location = (input.location || '').trim()
  const region = (input.region || '').trim() || inferPopupRegion(location, title)
  let startDate = normalizeToIsoDate(input.start_date) || todayIso
  let endDate = normalizeToIsoDate(input.end_date) || startDate
  if (startDate > endDate) {
    const tmp = startDate
    startDate = endDate
    endDate = tmp
  }

  const hours = (input.hours || '').trim()
  const fee = (input.fee || '').trim() || '무료 입장'
  const posterUrl = (input.poster_url || '').trim()
  const summary = (input.summary || '').trim()
  const detailContent = (input.detail_content || '').trim()
  const reservationUrl = (input.reservation_url || '').trim()

  const fullPayload: Record<string, unknown> = {
    title,
    region,
    location: location || `[${region}] 서울 팝업스토어`,
    start_date: startDate,
    end_date: endDate,
    hours,
    fee,
    poster_url: posterUrl,
    image_url: posterUrl,
    summary: summary || `${title} 팝업스토어`,
    description: summary || `${title} 팝업스토어`,
    detail_content: detailContent,
    reservation_url: reservationUrl,
    is_curated: true,
  }

  const strippedColumns = new Set<string>()
  let schemaNotice: string | undefined

  const buildPayload = () => {
    const payload: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(fullPayload)) {
      if (!strippedColumns.has(k)) {
        payload[k] = v
      }
    }
    // 신규 컬럼이 아직 테이블에 없을 때 description에 메타데이터를 무손실 보존
    if (
      strippedColumns.has('detail_content') ||
      strippedColumns.has('hours') ||
      strippedColumns.has('is_curated')
    ) {
      const meta: CuratedMetaFallback = {
        hours: hours || undefined,
        detailContent: detailContent || undefined,
        isCurated: true,
      }
      const baseSummary = summary || `${title} 팝업스토어`
      payload.description = `${baseSummary}${CURATED_FALLBACK_DELIMITER}${JSON.stringify(meta)}`
    }
    return payload
  }

  const executeWrite = async (targetMode: 'create' | 'edit', targetId?: string) => {
    for (let attempt = 0; attempt <= OPTIONAL_SCHEMA_COLUMNS.length + 1; attempt++) {
      const payload = buildPayload()

      if (targetMode === 'edit' && targetId) {
        const res = await supabase
          .from('popups')
          .update(payload)
          .eq('id', targetId)
          .select('*')

        if (!res.error) {
          if (Array.isArray(res.data) && res.data.length > 0) {
            return res.data[0] as SupabasePopupRow
          }
          // 해당 ID가 DB에 없는 경우(프리셋/외부 행사 수정 등) 신규 큐레이션으로 자동 등록
          return null
        }

        const missingCol = extractMissingColumnName(res.error.message)
        if (missingCol && (OPTIONAL_SCHEMA_COLUMNS as readonly string[]).includes(missingCol)) {
          strippedColumns.add(missingCol)
          schemaNotice =
            'Supabase public.popups 테이블에 확장 컬럼(supabase/popups_schema.sql)을 적용하면 더 깔끔하게 저장됩니다.'
          continue
        }

        // UUID 타입 불일치(예: popup_preset_01 같은 기존 ID) 시 신규 등록으로 전환
        if (res.error.code === '22P02' || res.error.message.toLowerCase().includes('invalid input syntax')) {
          return null
        }

        throw new Error(res.error.message)
      }

      // create 모드
      let res = await supabase.from('popups').insert(payload).select('*')

      if (res.error && res.error.message.toLowerCase().includes('null value in column "id"')) {
        res = await supabase
          .from('popups')
          .insert({ id: randomUUID(), ...payload })
          .select('*')
      }

      if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
        return res.data[0] as SupabasePopupRow
      }

      if (res.error) {
        const missingCol = extractMissingColumnName(res.error.message)
        if (missingCol && (OPTIONAL_SCHEMA_COLUMNS as readonly string[]).includes(missingCol)) {
          strippedColumns.add(missingCol)
          schemaNotice =
            'Supabase public.popups 테이블에 확장 컬럼(supabase/popups_schema.sql)을 적용하면 더 깔끔하게 저장됩니다.'
          continue
        }

        // 동일 제목이 이미 DB에 존재하는 경우(unique index 23505) 해당 행을 최신 큐레이션 내용으로 업데이트
        if (res.error.code === '23505' || res.error.message.toLowerCase().includes('duplicate')) {
          const { data: existingByTitle } = await supabase
            .from('popups')
            .select('id')
            .ilike('title', title)
            .limit(1)

          if (Array.isArray(existingByTitle) && existingByTitle[0]?.id) {
            const updatedRow = await supabase
              .from('popups')
              .update(payload)
              .eq('id', existingByTitle[0].id)
              .select('*')
            if (!updatedRow.error && Array.isArray(updatedRow.data) && updatedRow.data.length > 0) {
              return updatedRow.data[0] as SupabasePopupRow
            }
          }
        }

        throw new Error(res.error.message)
      }
    }

    throw new Error('팝업 저장 중 알 수 없는 오류가 발생했습니다.')
  }

  let savedRow: SupabasePopupRow | null = null
  if (mode === 'edit' && input.id) {
    savedRow = await executeWrite('edit', input.id)
  }
  if (!savedRow) {
    savedRow = await executeWrite('create')
  }
  if (!savedRow) {
    throw new Error('Supabase에 팝업 데이터를 저장하지 못했습니다.')
  }

  return {
    popup: mapSupabasePopupToItem(savedRow, todayIso),
    schemaNotice,
  }
}

/**
 * Supabase public.popups에서 지정된 ID의 팝업스토어 행 삭제 (관리자 전용)
 */
export async function deletePopupFromSupabase(id: string): Promise<{ deleted: boolean }> {
  const cleanId = id.trim()
  if (!cleanId) {
    throw new Error('삭제할 팝업 ID가 필요합니다.')
  }

  const supabase = getSupabaseServerClient()
  const { data, error } = await supabase
    .from('popups')
    .delete()
    .eq('id', cleanId)
    .select('id')

  if (error) {
    // 프리셋/외부 ID처럼 UUID 형식이 아닌 경우 안전하게 false 반환
    if (error.code === '22P02' || error.message.toLowerCase().includes('invalid input syntax')) {
      return { deleted: false }
    }
    throw new Error(error.message)
  }

  return {
    deleted: Array.isArray(data) && data.length > 0,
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
// [이미지 포스터 해석기: 1.5초 타임아웃 + 로고/배너 필터링]
// -------------------------------------------------------------
export async function extractOgImage(url: string, timeoutMs = 1500): Promise<string | null> {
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
      signal: AbortSignal.timeout(timeoutMs),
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
      if (!isLikelyLogoOrBannerImage(img)) {
        return img
      }
    }
  } catch {
    // 1.5초 타임아웃 또는 네트워크 오류 시 즉시 null
  }
  return null
}

interface NaverImageItem {
  title?: string
  link?: string
  thumbnail?: string
  sizeheight?: string | number
  sizewidth?: string | number
}

/**
 * 행사명에서 불필요한 괄호/중복 '팝업' 접미사를 정리해 "{행사명} 팝업 포스터" 검색 쿼리 생성
 */
export function buildPopupPosterQuery(title: string): string {
  const cleanTitle = title
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/팝업\s*스토어|팝업/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const base = cleanTitle || title.trim()
  return `${base} 팝업 포스터`
}

export async function fetchNaverSearchImage(
  query: string,
  clientId: string,
  clientSecret: string,
  timeoutMs = 1500,
): Promise<string | null> {
  try {
    const url = `https://naverapihub.apigw.ntruss.com/search/v1/image?query=${encodeURIComponent(query)}&display=8&sort=sim&format=json`
    const res = await fetch(url, {
      headers: {
        'X-NCP-APIGW-API-KEY-ID': clientId,
        'X-NCP-APIGW-API-KEY': clientSecret,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!res.ok) return null

    const data = await res.json()
    const items = Array.isArray(data.items) ? (data.items as NaverImageItem[]) : []
    if (items.length === 0) return null

    const scoredCandidates: Array<{ url: string; score: number }> = []

    for (const item of items) {
      const img = (item.link || item.thumbnail || '').trim()
      const imgTitle = (item.title || '').replace(/<[^>]*>/g, '').trim()

      if (isLikelyLogoOrBannerImage(img, imgTitle)) continue

      const w = Number(item.sizewidth) || 0
      const h = Number(item.sizeheight) || 0

      // 초소형 아이콘(200px 미만) 및 가로로 지나치게 긴 배너(비율 2.5배 초과) 제외
      if ((w > 0 && w < 200) || (h > 0 && h < 200)) continue
      if (w > 0 && h > 0 && (w / h > 2.5 || h / w > 3.2)) continue

      let score = 0
      // 세로형 포스터 또는 정사각형 현장 사진 우대
      if (w > 0 && h > 0) {
        if (h >= w) score += 20
        else if (w / h <= 1.6) score += 12
        if (w >= 500 && h >= 500) score += 10
      }

      const lowerTitle = imgTitle.toLowerCase()
      if (lowerTitle.includes('포스터') || lowerTitle.includes('poster')) score += 18
      if (lowerTitle.includes('팝업') || lowerTitle.includes('현장') || lowerTitle.includes('전시')) score += 10

      scoredCandidates.push({ url: img, score })
    }

    if (scoredCandidates.length === 0) return null

    scoredCandidates.sort((a, b) => b.score - a.score)
    return scoredCandidates[0].url
  } catch {
    // 1.5초 타임아웃 또는 오류 시 즉시 null
  }
  return null
}

/**
 * 빠른 포스터 이미지 해석기 (최대 1.5초 단위 타임아웃)
 * 1순위: 네이버 이미지 검색 API ("{행사명} 팝업 포스터") — 로고/배너 필터링 적용
 * 2순위: 원문 링크 og:image (로고/배너 필터링 적용)
 */
export async function resolvePopupPosterImage(
  title: string,
  urls: (string | undefined)[],
  clientId?: string,
  clientSecret?: string,
): Promise<string> {
  if (clientId && clientSecret) {
    const posterQuery = buildPopupPosterQuery(title)
    const naverImg = await fetchNaverSearchImage(posterQuery, clientId, clientSecret, 1500)
    if (naverImg) return naverImg
  }

  for (const url of urls) {
    if (!url || !url.startsWith('http')) continue
    const ogImg = await extractOgImage(url, 1500)
    if (ogImg) return ogImg
  }

  return ''
}
