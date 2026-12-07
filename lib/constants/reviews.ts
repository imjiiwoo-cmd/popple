/**
 * 실시간 방문 후기 포토 피드 데이터 모델 및 공통 단일 저장소 (Unified Review Store)
 * 실제 사용자가 작성한 후기만 저장·노출하며, 하드코딩된 샘플/가짜 후기는 제공하지 않습니다.
 */

import { supabase } from '@/lib/supabaseClient'

export interface Review {
  id: string
  eventId: string
  eventTitle: string
  author: string
  avatar: string
  avatarColor?: string
  rating: number // 1.0 ~ 5.0
  content: string
  imageUrl?: string
  likes: number
  commentsCount: number
  createdAt: string // e.g. "방금 전", "23분 전"
  timestamp: number // unix epoch ms
  tag?: string
  likedByUser?: boolean
}

/**
 * 실제 데이터 정확도 기준 적용: 하드코딩된 가짜/샘플 후기는 빈 배열로 유지
 */
export const REAL_REVIEWS_SEED: Review[] = []

// 과거 로컬스토리지에 남아있을 수 있는 레거시 샘플 후기 ID 필터링용
const LEGACY_SEED_IDS = new Set(['rev_01', 'rev_02', 'rev_03', 'rev_04', 'rev_05', 'rev_06'])

export const UNIFIED_REVIEWS_STORAGE_KEY = 'popple_unified_reviews'
export const POPPLE_REVIEWS_UPDATED_EVENT = 'popple_reviews_updated'

/**
 * 단일 공통 저장소에서 실제 사용자가 작성한 리뷰 목록만 최신순으로 조회
 */
export function getUnifiedReviews(): Review[] {
  if (typeof window === 'undefined') return []

  try {
    const raw = localStorage.getItem(UNIFIED_REVIEWS_STORAGE_KEY)
    if (!raw) return []

    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    const map = new Map<string, Review>()
    for (const item of parsed) {
      if (item && item.id && !LEGACY_SEED_IDS.has(String(item.id))) {
        map.set(item.id, item)
      }
    }

    const realReviews = Array.from(map.values())
    realReviews.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    return realReviews
  } catch (err) {
    console.warn('[reviews] getUnifiedReviews error:', err)
    return []
  }
}

/**
 * 특정 행사의 eventId 또는 행사 제목과 일치하는 실제 후기 목록 필터링
 */
export function getReviewsForEvent(eventId: string, eventTitle?: string): Review[] {
  const allReviews = getUnifiedReviews()
  const normalizedTitle = (eventTitle || '').trim().toLowerCase()

  return allReviews.filter((r) => {
    if (r.eventId && eventId && r.eventId === eventId) {
      return true
    }

    if (normalizedTitle && r.eventTitle) {
      const rTitle = r.eventTitle.trim().toLowerCase()
      if (rTitle === normalizedTitle) {
        return true
      }
    }

    return false
  })
}

export interface AddReviewInput {
  eventId: string
  eventTitle: string
  author: string
  avatar?: string
  avatarColor?: string
  rating: number
  content: string
  imageUrl?: string
  tag?: string
}

/**
 * 신규 후기 등록 시 [상세페이지 후기], [커뮤니티 피드], [홈 화면 생생 방문기] 3곳 전역 즉시 반영
 */
export function addUnifiedReview(input: AddReviewInput): Review {
  const allReviews = getUnifiedReviews()
  const now = Date.now()

  const newReview: Review = {
    id: `rev_${now}_${Math.random().toString(36).substring(2, 6)}`,
    eventId: input.eventId,
    eventTitle: input.eventTitle,
    author: input.author.trim() || '익명팝플',
    avatar: input.avatar || '/avatars/cat.png',
    avatarColor: input.avatarColor || 'bg-[#1884F7]',
    rating: input.rating,
    content: input.content.trim(),
    imageUrl: input.imageUrl,
    tag: input.tag || (input.eventTitle.includes('팝업') ? '#팝업후기' : '#축제후기'),
    likes: 0,
    commentsCount: 0,
    createdAt: '방금 전',
    timestamp: now,
    likedByUser: false,
  }

  // 1. 통합 리뷰 저장소에 저장
  const updatedReviews = [newReview, ...allReviews]
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(UNIFIED_REVIEWS_STORAGE_KEY, JSON.stringify(updatedReviews))
    } catch (e) {
      console.warn('[reviews] localStorage write failed:', e)
    }

    // 2. 커뮤니티 피드(popple_community_posts)에도 '축제후기'(photo) 카테고리로 실시간 동기화
    try {
      const rawPosts = localStorage.getItem('popple_community_posts')
      const communityPosts = rawPosts ? JSON.parse(rawPosts) : []
      const newCommunityPost = {
        id: `post_${newReview.id}`,
        category: 'photo',
        author: newReview.author,
        avatarColor: newReview.avatarColor || 'bg-[#1884F7]',
        content: `#[${newReview.eventTitle}]\n★ ${newReview.rating.toFixed(1)}점\n${newReview.content}`,
        imageUrl: newReview.imageUrl,
        createdAt: now,
        likes: 0,
        likedByUser: false,
        eventId: newReview.eventId,
        eventTitle: newReview.eventTitle,
        rating: newReview.rating,
        comments: [],
      }
      localStorage.setItem(
        'popple_community_posts',
        JSON.stringify([newCommunityPost, ...(Array.isArray(communityPosts) ? communityPosts : [])]),
      )
    } catch (e) {
      console.warn('[reviews] community post sync failed:', e)
    }

    // 3. 전역 실시간 브로드캐스트 이벤트 발송
    window.dispatchEvent(
      new CustomEvent(POPPLE_REVIEWS_UPDATED_EVENT, { detail: newReview }),
    )
  }

  // 4. Supabase DB reviews 테이블 비동기 추가 시도
  try {
    Promise.resolve(
      supabase
        .from('reviews')
        .insert({
          id: newReview.id,
          event_id: newReview.eventId,
          event_title: newReview.eventTitle,
          author: newReview.author,
          rating: newReview.rating,
          content: newReview.content,
          image_url: newReview.imageUrl,
          created_at: new Date(now).toISOString(),
        }),
    )
      .then(() => {})
      .catch(() => {})
  } catch {
    // ignore
  }

  return newReview
}

/**
 * 후기 좋아요 토글 및 전역 동기화
 */
export function toggleLikeUnifiedReview(reviewId: string): { likes: number; likedByUser: boolean } {
  const allReviews = getUnifiedReviews()
  let targetLikes = 0
  let targetLiked = false

  const updated = allReviews.map((r) => {
    if (r.id === reviewId) {
      const nextLiked = !r.likedByUser
      const nextLikes = nextLiked ? (r.likes || 0) + 1 : Math.max(0, (r.likes || 1) - 1)
      targetLikes = nextLikes
      targetLiked = nextLiked
      return {
        ...r,
        likedByUser: nextLiked,
        likes: nextLikes,
      }
    }
    return r
  })

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(UNIFIED_REVIEWS_STORAGE_KEY, JSON.stringify(updated))
      window.dispatchEvent(
        new CustomEvent(POPPLE_REVIEWS_UPDATED_EVENT, {
          detail: { id: reviewId, likes: targetLikes, likedByUser: targetLiked },
        }),
      )
    } catch {
      // ignore
    }
  }

  return { likes: targetLikes, likedByUser: targetLiked }
}

/**
 * 후기 데이터 변경 구독 리스너
 */
export function subscribeToReviews(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {}

  const handler = () => {
    callback()
  }

  window.addEventListener(POPPLE_REVIEWS_UPDATED_EVENT, handler)
  const storageHandler = (e: StorageEvent) => {
    if (e.key === UNIFIED_REVIEWS_STORAGE_KEY || e.key === 'popple_community_posts') {
      handler()
    }
  }
  window.addEventListener('storage', storageHandler)

  return () => {
    window.removeEventListener(POPPLE_REVIEWS_UPDATED_EVENT, handler)
    window.removeEventListener('storage', storageHandler)
  }
}
