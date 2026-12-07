'use client'

import { useEffect, useRef, useState } from 'react'
import {
  X,
  Upload,
  Link as LinkIcon,
  Image as ImageIcon,
  Sparkles,
  Calendar,
  Clock,
  MapPin,
  Ticket,
  FileText,
  Trash2,
  Loader2,
  CheckCircle2,
} from 'lucide-react'
import { type PoppleEvent, parseEventDateRange } from '@/lib/events'
import { clearAdminKey, getAdminKey, requestOpenAdminModal } from '@/lib/adminClient'

const REGION_OPTIONS = ['성수', '더현대', '홍대', '강남', '잠실', '기타'] as const

interface PopupEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  initialEvent?: PoppleEvent | null
  onClose: () => void
  onSaved: (savedPopup: PoppleEvent, schemaNotice?: string) => void
}

function getTodayIsoLocal(): string {
  const now = new Date()
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00`)
  if (Number.isNaN(d.getTime())) return isoDate
  d.setDate(d.getDate() + days)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function toInputIsoDate(raw?: string): string {
  if (!raw) return ''
  const digits = raw.replace(/\D/g, '')
  if (digits.length >= 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`
  }
  return ''
}

function inferRegionOption(event?: PoppleEvent | null): string {
  if (!event) return '성수'
  const explicit = (event.region || '').trim()
  if ((REGION_OPTIONS as readonly string[]).includes(explicit)) return explicit
  const combined = `${event.location || ''} ${event.title || ''}`
  if (combined.includes('성수') || combined.includes('성동구')) return '성수'
  if (combined.includes('더현대') || combined.includes('여의도')) return '더현대'
  if (combined.includes('홍대') || combined.includes('마포구') || combined.includes('연남')) return '홍대'
  if (combined.includes('강남') || combined.includes('압구정') || combined.includes('도산')) return '강남'
  if (combined.includes('잠실') || combined.includes('송파구') || combined.includes('롯데월드')) return '잠실'
  return '기타'
}

/**
 * 업로드한 포스터 이미지를 최대 960px JPEG Base64 데이터 URL로 압축 변환
 */
async function compressPosterFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('이미지 파일을 읽을 수 없습니다.'))
    reader.onload = () => {
      const img = new window.Image()
      img.onerror = () => reject(new Error('올바른 이미지 파일이 아닙니다.'))
      img.onload = () => {
        const MAX_SIZE = 960
        const scale = Math.min(1, MAX_SIZE / Math.max(img.width, img.height))
        const width = Math.max(1, Math.round(img.width * scale))
        const height = Math.max(1, Math.round(img.height * scale))

        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(String(reader.result || ''))
          return
        }
        ctx.fillStyle = '#FFFFFF'
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(img, 0, 0, width, height)
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      img.src = String(reader.result || '')
    }
    reader.readAsDataURL(file)
  })
}

export function PopupEditorModal({
  open,
  mode,
  initialEvent,
  onClose,
  onSaved,
}: PopupEditorModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [title, setTitle] = useState('')
  const [region, setRegion] = useState<string>('성수')
  const [location, setLocation] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [hours, setHours] = useState('')
  const [fee, setFee] = useState('')
  const [posterUrl, setPosterUrl] = useState('')
  const [summary, setSummary] = useState('')
  const [detailContent, setDetailContent] = useState('')
  const [reservationUrl, setReservationUrl] = useState('')

  const [isProcessingImage, setIsProcessingImage] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // 모달 열릴 때 초기값 세팅
  useEffect(() => {
    if (!open) return

    setErrorMsg(null)
    const today = getTodayIsoLocal()

    if (mode === 'edit' && initialEvent) {
      const parsedRange = parseEventDateRange(
        initialEvent.date,
        initialEvent.startDate,
        initialEvent.endDate,
      )
      setTitle(initialEvent.title || '')
      setRegion(inferRegionOption(initialEvent))
      setLocation(initialEvent.location || '')
      setStartDate(toInputIsoDate(parsedRange.startDate) || today)
      setEndDate(toInputIsoDate(parsedRange.endDate) || addDaysIso(today, 14))
      setHours(initialEvent.hours || initialEvent.operatingHours || '')
      setFee(initialEvent.fee || initialEvent.price || '무료 입장')
      setPosterUrl(initialEvent.posterUrl || initialEvent.imageUrl || initialEvent.poster || '')
      setSummary(initialEvent.summary || initialEvent.description || '')
      setDetailContent(initialEvent.detailContent || '')
      const rawUrl = initialEvent.reservationUrl || initialEvent.websiteUrl || ''
      setReservationUrl(rawUrl.includes('search.naver.com/search.naver') ? '' : rawUrl)
    } else {
      setTitle('')
      setRegion('성수')
      setLocation('')
      setStartDate(today)
      setEndDate(addDaysIso(today, 14))
      setHours('매일 11:00 - 20:00')
      setFee('무료 입장 / 현장 대기')
      setPosterUrl('')
      setSummary('')
      setDetailContent('')
      setReservationUrl('')
    }
  }, [open, mode, initialEvent])

  // ESC 키로 닫기 및 배경 스크롤 잠금
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose()
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, isSaving, onClose])

  if (!open) return null

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setIsProcessingImage(true)
    setErrorMsg(null)
    try {
      const dataUrl = await compressPosterFileToDataUrl(file)
      setPosterUrl(dataUrl)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '이미지 처리 중 오류가 발생했습니다.')
    } finally {
      setIsProcessingImage(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setErrorMsg('행사명을 입력해주세요.')
      return
    }
    if (!startDate || !endDate) {
      setErrorMsg('운영 시작일과 종료일을 모두 선택해주세요.')
      return
    }

    setIsSaving(true)
    setErrorMsg(null)

    try {
      const adminKey = getAdminKey()
      if (!adminKey) {
        requestOpenAdminModal()
        throw new Error('관리자 인증이 필요합니다. 비밀번호를 먼저 입력해주세요.')
      }

      const method = mode === 'edit' ? 'PATCH' : 'POST'
      const res = await fetch('/api/popups', {
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': adminKey,
        },
        body: JSON.stringify({
          id: mode === 'edit' ? initialEvent?.id : undefined,
          title: title.trim(),
          region,
          location: location.trim(),
          start_date: startDate,
          end_date: endDate,
          hours: hours.trim(),
          fee: fee.trim(),
          poster_url: posterUrl.trim(),
          summary: summary.trim(),
          detail_content: detailContent,
          reservation_url: reservationUrl.trim(),
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (res.status === 401) {
        clearAdminKey()
        requestOpenAdminModal()
        throw new Error(data.error || '관리자 인증이 만료되었거나 올바르지 않습니다.')
      }
      if (!res.ok || !data.success || !data.popup) {
        throw new Error(data.error || '저장에 실패했습니다. 잠시 후 다시 시도해주세요.')
      }

      onSaved(data.popup as PoppleEvent, data.schemaNotice)
      onClose()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '저장 중 오류가 발생했습니다.')
    } finally {
      setIsSaving(false)
    }
  }

  const isUploadedDataUrl = posterUrl.startsWith('data:image/')

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="popup-editor-title"
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in duration-150"
      onClick={() => {
        if (!isSaving) onClose()
      }}
    >
      <div
        className="relative w-full max-w-lg max-h-[92dvh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom-6 sm:zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 상단 헤더 */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0 bg-white">
          <div className="flex items-center gap-2">
            <div className="size-8 rounded-xl bg-[#E8F3FF] text-[#1884F7] flex items-center justify-center">
              <Sparkles className="size-4" />
            </div>
            <div>
              <h2 id="popup-editor-title" className="text-base font-black text-slate-900 leading-tight">
                {mode === 'edit' ? '행사 내용 수정' : '새 팝업스토어 직접 등록'}
              </h2>
              <p className="text-[11px] text-slate-400 font-medium">
                직접 등록·수정한 행사는 리스트 최상단에 우선 노출되며 자동 동기화 시 보호돼요
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            aria-label="닫기"
            className="size-9 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* 스크롤 폼 본문 */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {errorMsg && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-semibold text-rose-600">
              {errorMsg}
            </div>
          )}

          {/* 1. 기본 정보 */}
          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                행사명 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="예: 치이카와 클리닉 팝업스토어"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15 transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">지역 선택</label>
              <div className="flex flex-wrap gap-1.5">
                {REGION_OPTIONS.map((r) => {
                  const active = region === r
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRegion(r)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        active
                          ? 'bg-[#1884F7] text-white shadow-xs'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80'
                      }`}
                    >
                      {r}
                    </button>
                  )
                })}
              </div>
            </div>

            <div>
              <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                <MapPin className="size-3.5 text-slate-400" />
                <span>상세 장소 및 주소</span>
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="예: 서울 성동구 연무장길 84 (성수역 3번 출구)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15 transition-all"
              />
            </div>

            {/* 운영 기간 (시작일 / 종료일) */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                  <Calendar className="size-3.5 text-slate-400" />
                  <span>시작일 <span className="text-rose-500">*</span></span>
                </label>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-xs sm:text-sm font-medium text-slate-900 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
                />
              </div>
              <div>
                <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                  <Calendar className="size-3.5 text-slate-400" />
                  <span>종료일 <span className="text-rose-500">*</span></span>
                </label>
                <input
                  type="date"
                  required
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-xs sm:text-sm font-medium text-slate-900 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
                />
              </div>
            </div>

            {/* 운영 시간 & 입장료/예약 방식 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                  <Clock className="size-3.5 text-slate-400" />
                  <span>운영 시간</span>
                </label>
                <input
                  type="text"
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  placeholder="예: 매일 11:00 - 20:00"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
                />
              </div>
              <div>
                <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                  <Ticket className="size-3.5 text-slate-400" />
                  <span>입장료 / 예약 안내</span>
                </label>
                <input
                  type="text"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  placeholder="예: 무료 입장 / 네이버 사전예약"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
                />
              </div>
            </div>
          </div>

          {/* 2. 포스터 이미지 등록 (URL + 파일 직접 첨부 + 미리보기) */}
          <div className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <ImageIcon className="size-4 text-[#1884F7]" />
                <span>포스터 이미지</span>
              </label>

              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isProcessingImage}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#1884F7] text-slate-700 hover:text-[#1884F7] text-xs font-bold shadow-2xs transition-colors cursor-pointer"
                >
                  {isProcessingImage ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Upload className="size-3.5" />
                  )}
                  <span>내 기기에서 첨부</span>
                </button>
                {posterUrl && (
                  <button
                    type="button"
                    onClick={() => setPosterUrl('')}
                    aria-label="포스터 삭제"
                    className="inline-flex items-center justify-center size-7 rounded-lg bg-white border border-slate-200 text-slate-400 hover:text-rose-500 hover:border-rose-200 transition-colors cursor-pointer"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
            </div>

            <input
              type="text"
              value={isUploadedDataUrl ? '' : posterUrl}
              onChange={(e) => setPosterUrl(e.target.value)}
              placeholder={
                isUploadedDataUrl
                  ? '직접 첨부한 이미지가 적용되었습니다 (URL 입력 시 대체됨)'
                  : '포스터 이미지 URL 붙여넣기 (https://...)'
              }
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
            />

            {/* 실시간 미리보기 */}
            {posterUrl && (
              <div className="relative w-full h-44 rounded-xl overflow-hidden bg-slate-200/70 border border-slate-200">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={posterUrl}
                  alt="포스터 미리보기"
                  className="w-full h-full object-contain bg-slate-100"
                />
                <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-slate-900/75 text-white text-[10px] font-bold">
                  {isUploadedDataUrl ? '직접 첨부 이미지' : 'URL 미리보기'}
                </span>
              </div>
            )}
          </div>

          {/* 3. 한 줄 요약 & 상세 본문 */}
          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">한 줄 요약</label>
              <input
                type="text"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="예: 한정판 굿즈, 포토존, 럭키드로우 이벤트가 가득한 특별 팝업"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
              />
            </div>

            <div>
              <label className="flex items-center justify-between text-xs font-bold text-slate-700 mb-1.5">
                <span className="flex items-center gap-1">
                  <FileText className="size-3.5 text-slate-400" />
                  <span>상세 안내 / 이벤트 본문</span>
                </span>
                <span className="text-[11px] font-medium text-slate-400">줄바꿈 그대로 유지됨</span>
              </label>
              <textarea
                rows={8}
                value={detailContent}
                onChange={(e) => setDetailContent(e.target.value)}
                placeholder={`공식 인스타그램 공지나 상세 이벤트를 그대로 붙여넣어 보세요!\n\n예시)\n[EVENT 01] 방문 고객 전원 웰컴 스티커 증정\n[EVENT 02] 5만원 이상 구매 시 한정판 키링 100% 증정\n\n[사전예약 안내]\n- 네이버 예약 오픈: 매주 월요일 오후 2시\n- 현장 웨이팅: 오전 10:30부터 키오스크 등록 가능`}
                className="w-full rounded-2xl border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-sm text-slate-900 leading-relaxed placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15 resize-y"
              />
            </div>

            {/* 4. 공식 링크 */}
            <div>
              <label className="flex items-center gap-1 text-xs font-bold text-slate-700 mb-1.5">
                <LinkIcon className="size-3.5 text-slate-400" />
                <span>사전예약 / 공식 인스타그램 링크</span>
              </label>
              <input
                type="url"
                value={reservationUrl}
                onChange={(e) => setReservationUrl(e.target.value)}
                placeholder="https://booking.naver.com/... 또는 https://instagram.com/..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1884F7] focus:outline-none focus:ring-2 focus:ring-[#1884F7]/15"
              />
            </div>
          </div>

          {/* 하단 제출 버튼 영역 */}
          <div className="pt-2 pb-2 flex items-center gap-2.5 sticky bottom-0 bg-white">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-3 rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-sm font-bold transition-colors cursor-pointer"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={isSaving || isProcessingImage}
              className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-[#1884F7] hover:bg-[#1070D8] disabled:opacity-60 text-white text-sm font-black shadow-md shadow-sky-500/20 active:scale-[0.99] transition-all cursor-pointer"
            >
              {isSaving ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  <span>Supabase에 저장 중...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="size-4" />
                  <span>{mode === 'edit' ? '수정 내용 저장하기' : '팝업 등록하기'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
