import { randomUUID } from 'node:crypto'
import {
  WAITING_STATUS_CONFIG,
  computeWaitingAverage,
  normalizeWaitingStatus,
} from '@/lib/events'
import { verifyAdminRequest } from '@/lib/adminAuth'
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
      latestReportAt: null as string | null,
    }
  }

  const rows = Array.isArray(data) ? data : []
  const summary = computeWaitingAverage(rows)
  const latestReportAt = rows[0]?.created_at ? String(rows[0].created_at) : null

  return {
    ok: true as const,
    ...summary,
    latestReportAt,
  }
}

/**
 * GET /api/waiting?eventId=...
 * Supabase public.waiting_reports에서 최근 30분 제보를 불러와 평균 대기 상태와 제보 건수를 반환
 * - 최근 30분 내 유효 제보가 0건이면 status: null, reportCount: 0 반환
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
        latestReportAt: null,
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
      latestReportAt: result.latestReportAt,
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
        latestReportAt: refreshed.ok ? refreshed.latestReportAt : new Date().toISOString(),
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

/**
 * DELETE /api/waiting?eventId=... (관리자 시연 초기화 전용)
 * 특정 행사의 대기 제보 내역을 초기화해 '정보 없음(빈 상태)'으로 즉시 복귀
 */
export async function DELETE(request: Request) {
  if (!verifyAdminRequest(request)) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const eventId = (searchParams.get('eventId') || '').trim()
  if (!eventId) {
    return Response.json({ success: false, error: 'eventId is required' }, { status: 400 })
  }

  try {
    const supabase = getSupabaseServerClient()
    const { error } = await supabase
      .from('waiting_reports')
      .delete()
      .eq('event_id', eventId)

    if (error) {
      return Response.json({ success: false, error: error.message }, { status: 500 })
    }

    return Response.json({ success: true, eventId })
  } catch (err) {
    return Response.json(
      { success: false, error: err instanceof Error ? err.message : '초기화 실패' },
      { status: 500 },
    )
  }
}
