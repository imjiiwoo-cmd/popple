-- Supabase public.popups 테이블 생성 및 수동 큐레이션(직접 등록/수정) 컬럼 확장 SQL
-- Supabase Dashboard > SQL Editor에서 실행하세요. (기존 테이블이 있어도 안전하게 컬럼만 추가됩니다)

CREATE TABLE IF NOT EXISTS public.popups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '서울',
  location TEXT NOT NULL DEFAULT '',
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  hours TEXT DEFAULT '',
  fee TEXT DEFAULT '무료 입장',
  poster_url TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  description TEXT DEFAULT '',
  detail_content TEXT DEFAULT '',
  reservation_url TEXT DEFAULT '',
  is_curated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 기존 테이블에 신규 컬럼이 없는 경우 안전하게 추가
ALTER TABLE public.popups ADD COLUMN IF NOT EXISTS hours TEXT DEFAULT '';
ALTER TABLE public.popups ADD COLUMN IF NOT EXISTS poster_url TEXT DEFAULT '';
ALTER TABLE public.popups ADD COLUMN IF NOT EXISTS summary TEXT DEFAULT '';
ALTER TABLE public.popups ADD COLUMN IF NOT EXISTS detail_content TEXT DEFAULT '';
ALTER TABLE public.popups ADD COLUMN IF NOT EXISTS is_curated BOOLEAN NOT NULL DEFAULT FALSE;

-- 중복 제목 방지용 유니크 인덱스 및 조회 인덱스
CREATE UNIQUE INDEX IF NOT EXISTS popups_title_unique_idx ON public.popups (LOWER(TRIM(title)));
CREATE INDEX IF NOT EXISTS popups_end_date_idx ON public.popups (end_date);
CREATE INDEX IF NOT EXISTS popups_region_idx ON public.popups (region);
CREATE INDEX IF NOT EXISTS popups_is_curated_idx ON public.popups (is_curated DESC, end_date ASC);

-- Row Level Security (RLS) 정책
ALTER TABLE public.popups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public popups are viewable by everyone" ON public.popups;
CREATE POLICY "Public popups are viewable by everyone"
  ON public.popups
  FOR SELECT
  USING (true);

-- (선택) SUPABASE_SERVICE_ROLE_KEY 미사용 환경에서 직접 등록/수정 및 Cron 쓰기가 필요한 경우 아래 주석 해제
-- DROP POLICY IF EXISTS "Allow popups write access" ON public.popups;
-- CREATE POLICY "Allow popups write access"
--   ON public.popups
--   FOR ALL
--   USING (true)
--   WITH CHECK (true);
