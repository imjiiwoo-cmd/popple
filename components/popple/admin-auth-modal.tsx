'use client'

import { useEffect, useRef, useState } from 'react'
import { Lock, ShieldCheck, X, Loader2, Eye, EyeOff } from 'lucide-react'
import { setAdminKey } from '@/lib/adminClient'

interface AdminAuthModalProps {
  open: boolean
  onClose: () => void
  onAuthenticated?: () => void
}

export function AdminAuthModal({ open, onClose, onAuthenticated }: AdminAuthModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isVerifying, setIsVerifying] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPassword('')
    setShowPassword(false)
    setErrorMsg(null)
    const timer = setTimeout(() => {
      inputRef.current?.focus()
    }, 80)
    return () => clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isVerifying) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, isVerifying, onClose])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = password.trim()
    if (!trimmed) {
      setErrorMsg('관리자 비밀번호를 입력해주세요.')
      return
    }

    setIsVerifying(true)
    setErrorMsg(null)

    try {
      const res = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: trimmed }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.authorized) {
        setErrorMsg(data.error || '비밀번호가 일치하지 않습니다.')
        return
      }

      setAdminKey(trimmed)
      onAuthenticated?.()
      onClose()
    } catch {
      setErrorMsg('서버와 통신 중 오류가 발생했습니다.')
    } finally {
      setIsVerifying(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-auth-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      onClick={() => {
        if (!isVerifying) onClose()
      }}
    >
      <div
        className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl border border-slate-100 animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="size-9 rounded-xl bg-slate-900 text-white flex items-center justify-center">
              <Lock className="size-4" />
            </div>
            <div>
              <h2 id="admin-auth-title" className="text-base font-black text-slate-900">
                관리자 모드 인증
              </h2>
              <p className="text-[11px] text-slate-400 font-medium">
                팝업 등록·수정·삭제를 위해 비밀번호를 입력하세요
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isVerifying}
            aria-label="닫기"
            className="size-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {errorMsg && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-600">
              {errorMsg}
            </div>
          )}

          <div className="relative">
            <input
              ref={inputRef}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="관리자 비밀번호 입력"
              autoComplete="current-password"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-3.5 pr-10 py-2.5 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isVerifying}
              className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold transition-colors cursor-pointer"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={isVerifying}
              className="flex-1 flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-black transition-all active:scale-[0.99] cursor-pointer"
            >
              {isVerifying ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>검증 중...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="size-4" />
                  <span>잠금 해제</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
