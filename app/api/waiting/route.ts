import { randomUUID } from 'node:crypto'
import {
  WAITING_STATUS_CONFIG,
  computeWaitingAverage,
  normalizeWaitingStatus,
} from '@/lib/events'
import { getSupabaseServerClient } from '@/lib/supabaseServer'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const WINDOW_MINUTES = 30

async function fetchRecentWaitingSummary(eventId: string) {
  const supabase = getSupabaseServerClient()
  const cutoffIso = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString()

  const { data, error } = await supabase
    .from('waiting_reports')
    .select('status, score, created_at')
    .eq('event_id', eventId)
    .gte('created_at', cutoffIso)
    .order('created_at', { ascending: false })

  if (error) {
    return {
      ok: false as const,
      error: error.message,
      status: null,
      reportCount: 0,
      avgScore: null,
    }
  }

  const summary = computeWaitingAverage(Array.isArray(data) ? data : [])
  return {
    ok: true as const,
    ...summary,
  }
}

/**
 * GET /api/waiting?eventId=...
 * Supabase public.waiting_reports에서 최근 30분 제보를 불러와 평균 대기 상태와 제보 건수를 반환
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const eventId = (searchParams.get('eventId') || '').trim()

  if (!eventId) {
    return Response.json(
      { error: 'eventId query parameter is required' },
      { status: 400 },
    )
  }

  const result = await fetchRecentWaitingSummary(eventId)
  if (!result.ok) {
    return Response.json(
      {
        status: null,
        reportCount: 0,
        avgScore: null,
        windowMinutes: WINDOW_MINUTES,
        fallback: true,
        warning: result.error,
      },
      {
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      },
    )
  }

  return Response.json(
    {
      status: result.status,
      reportCount: result.reportCount,
      avgScore: result.avgScore,
      windowMinutes: WINDOW_MINUTES,
      fallback: false,
    },
    {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    },
  )
}

/**
 * POST /api/waiting
 * 사용자가 선택한 5단계 대기 상태를 waiting_reports에 INSERT한 뒤
 * 즉시 최근 30분 평균을 다시 계산해 반환
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      eventId?: string
      status?: string
    } | null

    const eventId = String(body?.eventId || '').trim()
    const status = normalizeWaitingStatus(body?.status)

    if (!eventId) {
      return Response.json({ success: false, error: 'eventId is required' }, { status: 400 })
    }
    if (!status) {
      return Response.json(
        { success: false, error: '유효하지 않은 대기 상태입니다.' },
        { status: 400 },
      )
    }

    const score = WAITING_STATUS_CONFIG[status].score
    const supabase = getSupabaseServerClient()

    let insertRes = await supabase.from('waiting_reports').insert({
      event_id: eventId,
      status,
      score,
    })

    if (
      insertRes.error &&
      insertRes.error.message.toLowerCase().includes('null value in column "id"')
    ) {
      insertRes = await supabase.from('waiting_reports').insert({
        id: randomUUID(),
        event_id: eventId,
        status,
        score,
      })
    }

    if (insertRes.error) {
      return Response.json({
        success: false,
        fallback: true,
        error: insertRes.error.message,
      })
    }

    // INSERT 직후 최근 30분 평균 재계산
    const refreshed = await fetchRecentWaitingSummary(eventId)
    return Response.json(
      {
        success: true,
        fallback: false,
        status: refreshed.ok && refreshed.status ? refreshed.status : status,
        reportCount: refreshed.ok ? refreshed.reportCount : 1,
        avgScore: refreshed.ok ? refreshed.avgScore : score,
        windowMinutes: WINDOW_MINUTES,
      },
      { status: 201 },
    )
  } catch (err) {
    return Response.json(
      {
        success: false,
        fallback: true,
        error: err instanceof Error ? err.message : '대기시간 제보 저장 중 오류가 발생했습니다.',
      },
      { status: 500 },
    )
  }
}
