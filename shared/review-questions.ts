import { platformText } from './platform-locales.ts'

// The fixed questions a guest is asked about a visit, by what they booked.
// The overall rating is always asked and stored on the review itself; these
// are the optional category scores beside it. A business cannot edit them yet.

export const REVIEW_SUBJECTS = ['restaurant', 'experience', 'legal_consultation', 'lodging'] as const
export type ReviewSubject = typeof REVIEW_SUBJECTS[number]

const REVIEW_CATEGORIES = {
  restaurant: [
    { key: 'food', label: 'site.photos.category_food' },
    { key: 'service', label: 'cms.review_service' },
    { key: 'atmosphere', label: 'cms.review_atmosphere' },
  ],
  experience: [
    { key: 'expertise', label: 'cms.review_host_expertise' },
    { key: 'organization', label: 'cms.review_organization' },
    { key: 'enjoyment', label: 'cms.review_enjoyment' },
  ],
  legal_consultation: [
    { key: 'listening', label: 'cms.review_listening' },
    { key: 'explanation', label: 'cms.review_explanation' },
    { key: 'next_steps', label: 'cms.review_next_steps' },
  ],
  lodging: [
    { key: 'cleanliness', label: 'cms.review_cleanliness' },
    { key: 'accuracy', label: 'cms.review_accuracy' },
    { key: 'check_in', label: 'stay.check_in' },
    { key: 'communication', label: 'cms.review_communication' },
  ],
} as const satisfies Record<ReviewSubject, ReadonlyArray<{ key: string; label: string }>>

export type ReviewCategory = typeof REVIEW_CATEGORIES[ReviewSubject][number]['key']

export function reviewCategories(locale = 'en'): Record<ReviewSubject, ReadonlyArray<{ key: ReviewCategory; label: string }>> {
  const questions = (subject: ReviewSubject) => REVIEW_CATEGORIES[subject].map(question => ({ key: question.key, label: platformText(locale, question.label) }))
  return { restaurant: questions('restaurant'), experience: questions('experience'), legal_consultation: questions('legal_consultation'), lodging: questions('lodging') }
}

export const REVIEW_CATEGORY_KEYS = [...new Set(REVIEW_SUBJECTS.flatMap(subject => REVIEW_CATEGORIES[subject].map(category => category.key)))] as ReviewCategory[]

/** What a booked visit is reviewed as: a stay, or a booking of a table, a consultation or an experience. */
export function reviewSubject(bookingType: 'booking' | 'stay', productKind: string | null): ReviewSubject {
  if (bookingType === 'stay') return 'lodging'
  if (productKind === 'table') return 'restaurant'
  if (productKind === 'service') return 'legal_consultation'
  if (productKind === 'experience') return 'experience'
  throw new Error(`A ${productKind ?? 'missing'} product has no review questions`)
}

