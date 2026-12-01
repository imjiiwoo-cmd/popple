import { isEventOperatingInRange } from '@/lib/events'
import { fetchPopupsFromSupabase } from '@/lib/popups'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * GET /api/popups
 * - 1순위: Supabase public.popups 테이블에서 현재 진행 중(end_date >= 오늘)인 팝업스토어 조회
 * - 보조용: Supabase 테이블이 비어있을 때만 기존 정적 프리셋(PRESET_POPUPS) 사용
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const regionParam = (searchParams.get('region') || searchParams.get('category') || '').trim()
  const startParam = (searchParams.get('startDate') || '').replace(/\D/g, '')
  const endParam = (searchParams.get('endDate') || '').replace(/\D/g, '')

  const { popups: fetchedPopups, allCount, source } = await fetchPopupsFromSupabase(regionParam)

  let filtered = fetchedPopups

  // 주간 날짜 범위 파라미터(startDate, endDate) 필터링: 해당 기간 운영 중인 팝업만 반환
  if (startParam && endParam) {
    filtered = filtered.filter((p) => isEventOperatingInRange(p, startParam, endParam))
  }

  return Response.json(
    {
      popups: filtered,
      total: filtered.length,
      allCount,
      source,
      cached: false,
    },
    {
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
      },
    },
  )
}
