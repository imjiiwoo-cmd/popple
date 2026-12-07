import { createHash, timingSafeEqual } from 'node:crypto'

const DEFAULT_ADMIN_PASSWORD = 'popple1234'

/**
 * 서버 관리자 비밀번호 조회
 * - 환경변수 ADMIN_PASSWORD가 설정되어 있으면 해당 값 사용
 * - 미설정 시 기본 폴백 값('popple1234') 사용
 */
export function getServerAdminPassword(): string {
  const configured = process.env.ADMIN_PASSWORD?.trim()
  return configured && configured.length > 0 ? configured : DEFAULT_ADMIN_PASSWORD
}

/**
 * 타이밍 공격에 안전한 상수 시간 비밀번호 비교
 */
export function verifyAdminPassword(candidate?: string | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false
  const trimmed = candidate.trim()
  if (!trimmed) return false

  const expected = getServerAdminPassword()
  const hashA = createHash('sha256').update(trimmed).digest()
  const hashB = createHash('sha256').update(expected).digest()
  return timingSafeEqual(hashA, hashB)
}

/**
 * API 요청 헤더(x-admin-password) 기반 관리자 인증 검증
 */
export function verifyAdminRequest(request: Request): boolean {
  const headerPassword = request.headers.get('x-admin-password')
  return verifyAdminPassword(headerPassword)
}
