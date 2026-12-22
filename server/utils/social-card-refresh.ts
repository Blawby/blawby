export type SocialCardRefreshKind = 'generated' | 'reused' | 'skipped' | 'failed'

export interface OrganizationSocialCardRefresh {
  id: string
  status: 'pending' | 'complete' | 'failed'
  cursor: string | null
  error: string | null
}

export interface SocialCardRefreshSummary {
  generated: number
  reused: number
  skipped: number
  failed: number
  total: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isOrganizationSocialCardRefresh(value: unknown): value is OrganizationSocialCardRefresh {
  return isRecord(value) && typeof value.id === 'string'
    && (value.status === 'pending' || value.status === 'complete' || value.status === 'failed')
    && (value.cursor === null || typeof value.cursor === 'string')
    && (value.error === null || typeof value.error === 'string')
}

export function summarizeSocialCardRefreshResults(
  results: readonly { kind: SocialCardRefreshKind }[],
): SocialCardRefreshSummary {
  const summary: SocialCardRefreshSummary = {
    generated: 0,
    reused: 0,
    skipped: 0,
    failed: 0,
    total: results.length,
  }
  for (const result of results) summary[result.kind] += 1
  return summary
}
