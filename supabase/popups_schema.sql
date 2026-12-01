-- Supabase public.popups 테이블 생성 및 권한 설정 SQL
-- Supabase Dashboard > SQL Editor에서 1회 실행하세요.

CREATE TABLE IF NOT EXISTS public.popups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '서울',
  location TEXT NOT NULL DEFAULT '',
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  fee TEXT DEFAULT '무료 입장',
  description TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  reservation_url TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 중복 제목 방지용 유니크 인덱스 및 종료일 조회 인덱스
CREATE UNIQUE INDEX IF NOT EXISTS popups_title_unique_idx ON public.popups (LOWER(TRIM(title)));
CREATE INDEX IF NOT EXISTS popups_end_date_idx ON public.popups (end_date);
CREATE INDEX IF NOT EXISTS popups_region_idx ON public.popups (region);

-- Row Level Security (RLS) 정책: 누구나 조회 가능, 서비스 롤(Cron)은 전체 쓰기 가능
ALTER TABLE public.popups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public popups are viewable by everyone" ON public.popups;
CREATE POLICY "Public popups are viewable by everyone"
  ON public.popups
  FOR SELECT
  USING (true);

-- (선택) SUPABASE_SERVICE_ROLE_KEY 미사용 환경에서 anon 키로 Cron 테스트가 필요한 경우 아래 주석 해제
-- DROP POLICY IF EXISTS "Allow cron write access on popups" ON public.popups;
-- CREATE POLICY "Allow cron write access on popups"
--   ON public.popups
--   FOR ALL
--   USING (true)
--   WITH CHECK (true);
