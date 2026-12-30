// The fixed questions a guest is asked about a visit, by what they booked.
// The overall rating is always asked and stored on the review itself; these
// are the optional category scores beside it. A business cannot edit them yet.

export const REVIEW_SUBJECTS = ['restaurant', 'experience', 'legal_consultation', 'lodging'] as const
export type ReviewSubject = typeof REVIEW_SUBJECTS[number]

export const REVIEW_CATEGORIES = {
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
    { key: 'location', label: 'cms.location' },
    { key: 'value', label: 'cms.review_value' },
  ],
} as const satisfies Record<ReviewSubject, ReadonlyArray<{ key: string; label: string }>>

export type ReviewCategory = typeof REVIEW_CATEGORIES[ReviewSubject][number]['key']

export const REVIEW_CATEGORY_KEYS = REVIEW_SUBJECTS.flatMap(subject => REVIEW_CATEGORIES[subject].map(category => category.key))
