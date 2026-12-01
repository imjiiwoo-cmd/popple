import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://lyhkeknampffrzdsexrp.supabase.co'

/**
 * 서버 전용 Supabase 클라이언트 생성기
 * - Cron 작업(삭제/삽입 등 쓰기)에는 SUPABASE_SERVICE_ROLE_KEY가 설정되어 있으면 우선 사용해 RLS를 우회합니다.
 * - 서비스 롤 키가 없는 경우 NEXT_PUBLIC_SUPABASE_ANON_KEY로 폴백합니다.
 */
export function getSupabaseServerClient(): SupabaseClient {
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    'sb_publishable_dIrpmZGW7ZDeeTM04udg9g_MKzLppdk'

  return createClient(supabaseUrl, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}
