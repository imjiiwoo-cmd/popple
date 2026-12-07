import { verifyAdminPassword } from '@/lib/adminAuth'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * POST /api/admin/verify
 * 클라이언트가 입력한 관리자 비밀번호를 서버 환경변수 ADMIN_PASSWORD와 검증
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as { password?: string } | null
    const password = body?.password ?? request.headers.get('x-admin-password') ?? ''

    if (!verifyAdminPassword(password)) {
      return Response.json(
        {
          authorized: false,
          error: '관리자 비밀번호가 올바르지 않습니다.',
        },
        { status: 401 },
      )
    }

    return Response.json({
      authorized: true,
    })
  } catch {
    return Response.json(
      {
        authorized: false,
        error: '인증 확인 중 오류가 발생했습니다.',
      },
      { status: 500 },
    )
  }
}

/**
 * GET /api/admin/verify
 * x-admin-password 헤더로 세션에 저장된 키가 여전히 유효한지 확인
 */
export async function GET(request: Request) {
  const headerPassword = request.headers.get('x-admin-password')
  const authorized = verifyAdminPassword(headerPassword)
  return Response.json(
    { authorized },
    { status: authorized ? 200 : 401 },
  )
}
