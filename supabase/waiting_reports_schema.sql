-- Supabase public.waiting_reports 테이블 생성 및 인덱스/RLS 설정 SQL
-- Supabase Dashboard > SQL Editor에서 1회 실행하세요.

CREATE TABLE IF NOT EXISTS public.waiting_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SMOOTH', 'NORMAL', 'MODERATE', 'CROWDED', 'CLOSED')),
  score SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 최근 30분 행사별 제보 고속 조회용 복합 인덱스
CREATE INDEX IF NOT EXISTS waiting_reports_event_created_idx
  ON public.waiting_reports (event_id, created_at DESC);

-- Row Level Security (RLS) 정책: 누구나 최근 30분 제보 조회 및 신규 제보 등록 가능
ALTER TABLE public.waiting_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Waiting reports are viewable by everyone" ON public.waiting_reports;
CREATE POLICY "Waiting reports are viewable by everyone"
  ON public.waiting_reports
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Anyone can insert waiting reports" ON public.waiting_reports;
CREATE POLICY "Anyone can insert waiting reports"
  ON public.waiting_reports
  FOR INSERT
  WITH CHECK (true);
