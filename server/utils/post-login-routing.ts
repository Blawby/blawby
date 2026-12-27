import { bound, mergeStatements, type BatchQuery } from '~/server/db'
import { prepareBuyerActivityPresence } from '~/server/domain/payments/buyer'
import { prepareActiveOnboardingDraft } from '~/server/utils/onboarding-drafts'
import { WEBSITE_ONBOARDING_EXIT_PATH, WEBSITE_ONBOARDING_PATH } from '~/shared/onboarding-flow'

export type PostLoginDestination = `/dashboard/${string}`

/**
 * Where a signed-in session belongs, and whether Better Auth has to be told
 * first.
 *
 * `activate` is the one organization a session must be switched into before it
 * lands: the caller owns that side effect because it holds the request headers.
 * `choose` is every case where more than one organization could be meant —
 * nothing here picks for the person. Sorting the list by `createdAt` and taking
 * the first entry is what this replaces (#905): it read as a decision while
 * being an accident of insertion order.
 */
export type PostLoginRoute =
  | { kind: 'enter', destination: PostLoginDestination }
  | { kind: 'activate', organizationId: string, destination: PostLoginDestination }
  | { kind: 'choose', destination: '/dashboard/select-organization' }
  | { kind: 'onboard', destination: typeof WEBSITE_ONBOARDING_PATH | typeof WEBSITE_ONBOARDING_EXIT_PATH }

/** Every member, whatever their role, starts on their workspace's Today: its tabs offer only what their role opens. */
function organizationDestination(organization: { slug: string }): PostLoginDestination {
  return `/dashboard/${encodeURIComponent(organization.slug)}`
}

export function preparePostLoginRoute(user: string | BatchQuery) {
  const id = bound(user)
  const loginUser = { query: '(SELECT id FROM login_user)' }
  const draft = prepareActiveOnboardingDraft(loginUser, true)
  const activity = prepareBuyerActivityPresence(loginUser)
  const routing = mergeStatements(null, [
    { query: 'SELECT id, organization_id, status, created_at FROM unfinished_draft', order: 'created_at, id' },
    { query: 'SELECT id, slug FROM eligible_memberships' },
    {
      query: `SELECT CASE WHEN ${loginUser.query} IS NULL OR EXISTS (SELECT 1 FROM eligible_memberships) THEN 0
        ELSE EXISTS (${activity.query}) END AS has_buyer_activity`,
      params: activity.params,
    },
  ], [
    { query: `login_user AS MATERIALIZED (SELECT ${id.query} AS id)`, params: id.params },
    { query: `unfinished_draft AS MATERIALIZED (${draft.query.query})`, params: draft.query.params },
    { query: `eligible_memberships AS MATERIALIZED (
        SELECT o.id, o.slug FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ${loginUser.query} AND o.id IS NOT (SELECT organization_id FROM unfinished_draft LIMIT 1)
      )` },
  ])
  return {
    queries: [routing.query],
    read(activeOrganizationId: string | null, [result]: D1Result[]): PostLoginRoute {
      const [draftResult, membershipResult, activityResult] = routing.read(result!)
      const unfinished = draft.read(draftResult!)
      const organizations = membershipResult!.results as Array<{ id: string; slug: string }>
      const active = organizations.find(organization => organization.id === activeOrganizationId)
      if (active) return { kind: 'enter', destination: organizationDestination(active) }

      const [only, another] = organizations
      if (another) return { kind: 'choose', destination: '/dashboard/select-organization' }
      if (only) return { kind: 'activate', organizationId: only.id, destination: organizationDestination(only) }
      if ((activityResult!.results[0] as { has_buyer_activity: number }).has_buyer_activity) return { kind: 'enter', destination: '/dashboard/account' }
      return { kind: 'onboard', destination: unfinished?.status === 'active' ? WEBSITE_ONBOARDING_EXIT_PATH : WEBSITE_ONBOARDING_PATH }
    },
  }
}
