import { platformText } from './platform-locales.ts'
import { REVIEW_CATEGORIES, REVIEW_SUBJECTS, type ReviewCategory, type ReviewSubject } from './review-categories.ts'

export * from './review-categories.ts'

const categoryLabels = new Map(REVIEW_SUBJECTS.flatMap(subject => REVIEW_CATEGORIES[subject].map(question => [question.key, question.label] as const)))

export function reviewCategoryLabel(category: ReviewCategory, locale: string): string {
  return platformText(locale, categoryLabels.get(category)!)
}

export function reviewCategories(locale = 'en'): Record<ReviewSubject, ReadonlyArray<{ key: ReviewCategory; label: string }>> {
  const questions = (subject: ReviewSubject) => REVIEW_CATEGORIES[subject].map(question => ({ key: question.key, label: platformText(locale, question.label) }))
  return { restaurant: questions('restaurant'), experience: questions('experience'), legal_consultation: questions('legal_consultation'), lodging: questions('lodging') }
}

/** What a booked visit is reviewed as: a stay, or a booking of a table, a consultation or an experience. */
export function reviewSubject(bookingType: 'booking' | 'stay', productKind: string | null): ReviewSubject {
  if (bookingType === 'stay') return 'lodging'
  if (productKind === 'table') return 'restaurant'
  if (productKind === 'service') return 'legal_consultation'
  if (productKind === 'experience') return 'experience'
  throw new Error(`A ${productKind ?? 'missing'} product has no review questions`)
}

