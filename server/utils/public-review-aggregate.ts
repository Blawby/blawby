import type { BatchQuery } from '~/server/db'

/**
 * The rating a site shows: the reviews the business approved for it, never a
 * provider's own score. Every public surface reads this one aggregate.
 */
export interface PublicReviewAggregate {
  rating: number
  review_count: number
  distribution: Array<{ star: number; count: number }>
}

/** `scope` narrows approved reviews (`reviews` unaliased); its params follow. */
export function publicReviewAggregateQuery(scope: string, params: unknown[]): BatchQuery {
  return { query: `SELECT rating, COUNT(*) AS count FROM reviews WHERE status = 'approved' AND ${scope} GROUP BY rating`, params }
}

export function readPublicReviewAggregate(rows: readonly Record<string, unknown>[]): PublicReviewAggregate | null {
  const counts = new Map(rows.map(row => [Number(row.rating), Number(row.count)]))
  const review_count = [...counts.values()].reduce((sum, count) => sum + count, 0)
  if (!review_count) return null
  return {
    rating: [...counts].reduce((sum, [star, count]) => sum + star * count, 0) / review_count,
    review_count,
    distribution: [1, 2, 3, 4, 5].map(star => ({ star, count: counts.get(star) ?? 0 })),
  }
}
