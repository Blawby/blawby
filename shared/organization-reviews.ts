// Owner-entered review vocabulary, shared by the server, the MCP tools and the
// dashboard so the enum is declared once.
export const OWNER_REVIEW_COLLECTION_METHODS = ['in_person', 'email', 'phone', 'migration', 'other'] as const
export type OwnerReviewCollectionMethod = typeof OWNER_REVIEW_COLLECTION_METHODS[number]

// `private`: a guest's review without their consent to publish. It is never moderated.
export const OWNER_REVIEW_STATUSES = ['pending', 'approved', 'rejected', 'private'] as const
export type OwnerReviewStatus = typeof OWNER_REVIEW_STATUSES[number]
