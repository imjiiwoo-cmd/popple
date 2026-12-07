'use client'

import { useEffect, useState } from 'react'
import type { PoppleEvent } from '@/lib/events'

export const ADMIN_STORAGE_KEY = 'popple_admin_key'
export const DEMO_WAITING_STORAGE_KEY = 'popple_demo_waiting_mode'
const ADMIN_CHANGE_EVENT = 'popple-admin-mode-change'
const ADMIN_OPEN_MODAL_EVENT = 'popple-admin-open-modal'
const ADMIN_OPEN_CREATE_POPUP_EVENT = 'popple-admin-open-create-popup'
const POPUPS_UPDATED_EVENT = 'popple-popups-updated'
const DEMO_WAITING_CHANGE_EVENT = 'popple-demo-waiting-change'

export function getAdminKey(): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.sessionStorage.getItem(ADMIN_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function setAdminKey(password: string): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(ADMIN_STORAGE_KEY, password)
    window.dispatchEvent(new Event(ADMIN_CHANGE_EVENT))
  } catch {
    // sessionStorage 사용 불가 환경 무시
  }
}

export function clearAdminKey(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(ADMIN_STORAGE_KEY)
    window.dispatchEvent(new Event(ADMIN_CHANGE_EVENT))
  } catch {
    // 무시
  }
}

export function requestOpenAdminModal(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(ADMIN_OPEN_MODAL_EVENT))
}

export function subscribeToOpenAdminModal(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(ADMIN_OPEN_MODAL_EVENT, handler)
  return () => window.removeEventListener(ADMIN_OPEN_MODAL_EVENT, handler)
}

export function requestOpenCreatePopupModal(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(ADMIN_OPEN_CREATE_POPUP_EVENT))
}

export function subscribeToOpenCreatePopupModal(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(ADMIN_OPEN_CREATE_POPUP_EVENT, handler)
  return () => window.removeEventListener(ADMIN_OPEN_CREATE_POPUP_EVENT, handler)
}

export function notifyPopupsUpdated(savedPopup?: PoppleEvent): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<PoppleEvent | undefined>(POPUPS_UPDATED_EVENT, {
      detail: savedPopup,
    }),
  )
}

export function subscribeToPopupsUpdated(
  handler: (savedPopup?: PoppleEvent) => void,
): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = (e: Event) => {
    handler((e as CustomEvent<PoppleEvent | undefined>).detail)
  }
  window.addEventListener(POPUPS_UPDATED_EVENT, listener)
  return () => window.removeEventListener(POPUPS_UPDATED_EVENT, listener)
}

export function getDemoWaitingMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.sessionStorage.getItem(DEMO_WAITING_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export function setDemoWaitingMode(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    if (enabled) {
      window.sessionStorage.setItem(DEMO_WAITING_STORAGE_KEY, 'true')
    } else {
      window.sessionStorage.removeItem(DEMO_WAITING_STORAGE_KEY)
    }
    window.dispatchEvent(
      new CustomEvent<boolean>(DEMO_WAITING_CHANGE_EVENT, { detail: enabled }),
    )
  } catch {
    // 무시
  }
}

export function useDemoWaitingMode() {
  const [isDemoWaiting, setIsDemoWaitingState] = useState<boolean>(false)

  useEffect(() => {
    const sync = () => setIsDemoWaitingState(getDemoWaitingMode())
    sync()
    window.addEventListener(DEMO_WAITING_CHANGE_EVENT, sync)
    return () => window.removeEventListener(DEMO_WAITING_CHANGE_EVENT, sync)
  }, [])

  return {
    isDemoWaiting,
    enableDemoWaiting: () => setDemoWaitingMode(true),
    resetDemoWaiting: () => setDemoWaitingMode(false),
    toggleDemoWaiting: () => setDemoWaitingMode(!getDemoWaitingMode()),
  }
}

/**
 * 현재 세션의 관리자 모드 상태를 구독하는 훅
 */
export function useAdminMode() {
  const [adminKey, setAdminKeyState] = useState<string>('')

  useEffect(() => {
    const sync = () => setAdminKeyState(getAdminKey())
    sync()
    window.addEventListener(ADMIN_CHANGE_EVENT, sync)
    return () => window.removeEventListener(ADMIN_CHANGE_EVENT, sync)
  }, [])

  return {
    isAdmin: Boolean(adminKey),
    adminKey,
    openAdminModal: requestOpenAdminModal,
    lockAdminMode: clearAdminKey,
  }
}
