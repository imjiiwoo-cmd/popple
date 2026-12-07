import { isEventOperatingInRange } from '@/lib/events'
import { verifyAdminRequest } from '@/lib/adminAuth'
import {
  type CuratedPopupInput,
  deletePopupFromSupabase,
  fetchPopupsFromSupabase,
  saveCuratedPopupToSupabase,
} from '@/lib/popups'

export const dynamic = 'force-dynamic'
export const revalidate = 0

function unauthorizedAdminResponse() {
  return Response.json(
    {
      success: false,
      error: '관리자 인증이 필요합니다. (401 Unauthorized)',
    },
    { status: 401 },
  )
}

/**
 * GET /api/popups
 * - 1순위: Supabase public.popups 테이블에서 현재 진행 중(end_date >= 오늘)인 팝업스토어 조회
 * - 직접 큐레이션(is_curated = true) 행사가 최상단에 우선 노출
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
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  )
}

/**
 * POST /api/popups (관리자 전용)
 * x-admin-password 헤더 검증 후 Supabase public.popups에 is_curated = true로 신규 등록
 */
export async function POST(request: Request) {
  if (!verifyAdminRequest(request)) {
    return unauthorizedAdminResponse()
  }

  try {
    const body = (await request.json().catch(() => null)) as Partial<CuratedPopupInput> | null
    if (!body || !body.title?.trim()) {
      return Response.json(
        { success: false, error: '행사명(title)을 입력해주세요.' },
        { status: 400 },
      )
    }
    if (!body.start_date || !body.end_date) {
      return Response.json(
        { success: false, error: '운영 시작일과 종료일을 입력해주세요.' },
        { status: 400 },
      )
    }

    const { popup, schemaNotice } = await saveCuratedPopupToSupabase(
      {
        title: body.title,
        region: body.region,
        location: body.location,
        start_date: body.start_date,
        end_date: body.end_date,
        hours: body.hours,
        fee: body.fee,
        poster_url: body.poster_url,
        summary: body.summary,
        detail_content: body.detail_content,
        reservation_url: body.reservation_url,
      },
      'create',
    )

    return Response.json(
      {
        success: true,
        popup,
        schemaNotice,
      },
      { status: 201 },
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : '팝업 등록 중 오류가 발생했습니다.'
    console.error('[popple-popups] POST error:', message)
    return Response.json(
      {
        success: false,
        error: message,
      },
      { status: 500 },
    )
  }
}

async function handleUpdatePopup(request: Request) {
  if (!verifyAdminRequest(request)) {
    return unauthorizedAdminResponse()
  }

  try {
    const body = (await request.json().catch(() => null)) as Partial<CuratedPopupInput> | null
    if (!body || !body.title?.trim()) {
      return Response.json(
        { success: false, error: '행사명(title)을 입력해주세요.' },
        { status: 400 },
      )
    }
    if (!body.start_date || !body.end_date) {
      return Response.json(
        { success: false, error: '운영 시작일과 종료일을 입력해주세요.' },
        { status: 400 },
      )
    }

    const { popup, schemaNotice } = await saveCuratedPopupToSupabase(
      {
        id: body.id,
        title: body.title,
        region: body.region,
        location: body.location,
        start_date: body.start_date,
        end_date: body.end_date,
        hours: body.hours,
        fee: body.fee,
        poster_url: body.poster_url,
        summary: body.summary,
        detail_content: body.detail_content,
        reservation_url: body.reservation_url,
      },
      'edit',
    )

    return Response.json({
      success: true,
      popup,
      schemaNotice,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : '팝업 수정 중 오류가 발생했습니다.'
    console.error('[popple-popups] PATCH/PUT error:', message)
    return Response.json(
      {
        success: false,
        error: message,
      },
      { status: 500 },
    )
  }
}

/**
 * PATCH / PUT /api/popups (관리자 전용)
 * x-admin-password 헤더 검증 후 기존 팝업/행사 내용 수정
 */
export async function PATCH(request: Request) {
  return handleUpdatePopup(request)
}

export async function PUT(request: Request) {
  return handleUpdatePopup(request)
}

/**
 * DELETE /api/popups (관리자 전용)
 * x-admin-password 헤더 검증 후 지정된 ID 팝업 삭제 (?id=... 또는 JSON body { id })
 */
export async function DELETE(request: Request) {
  if (!verifyAdminRequest(request)) {
    return unauthorizedAdminResponse()
  }

  try {
    const { searchParams } = new URL(request.url)
    let targetId = (searchParams.get('id') || '').trim()

    if (!targetId) {
      const body = (await request.json().catch(() => null)) as { id?: string } | null
      targetId = String(body?.id || '').trim()
    }

    if (!targetId) {
      return Response.json(
        { success: false, error: '삭제할 팝업 ID가 필요합니다.' },
        { status: 400 },
      )
    }

    const { deleted } = await deletePopupFromSupabase(targetId)
    return Response.json({
      success: true,
      deleted,
      deletedId: targetId,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : '팝업 삭제 중 오류가 발생했습니다.'
    console.error('[popple-popups] DELETE error:', message)
    return Response.json(
      {
        success: false,
        error: message,
      },
      { status: 500 },
    )
  }
}
