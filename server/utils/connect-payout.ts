import type { H3Event } from 'nitro'
import { readDashboardMemberResources, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { stripeConnectedAccountQuery, stripeConnectedAccountFromRow, STRIPE_CONNECT_ONBOARDING_COUNTRIES } from '~/server/utils/stripe-connect'

/**
 * The organization's Stripe Connect account as stored, in one D1 batch: Stripe's v2 account events keep its status and requirements
 * current (server/utils/stripe-connect-events.ts), so reading it asks Stripe nothing. Connecting it is an integration change (owner and
 * admin, per utils/organization-access.ts), and `can_manage` says whether the viewer may.
 */
export async function readConnect(event: H3Event, slug: string) {
  const plan = prepareConnect()
  return plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
}

/** The stored Connect account and the onboarding country beside it, as statements a screen's batch carries. */
export function prepareConnect() {
  return {
    queries: [
      stripeConnectedAccountQuery({ sql: BATCH_VIEWER.organization }),
      { query: `SELECT json_extract(payload_json, '$.source.details.country') AS country FROM onboarding_drafts
        WHERE organization_id = ${BATCH_VIEWER.organization} AND status = 'committed' ORDER BY committed_at DESC, id DESC LIMIT 1`, params: [] },
    ],
    async read({ db, organization, rows }: Pick<MemberResources, 'db' | 'organization' | 'rows'>) {
      const can_manage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })
      const account = stripeConnectedAccountFromRow(rows[0]!.results[0])
      const answer = (rows[1]!.results[0] as { country: string | null } | undefined)?.country
      const countries = STRIPE_CONNECT_ONBOARDING_COUNTRIES
      const suggested_country = answer && countries.includes(answer) ? answer : null
      return { organization, db, can_manage, account, countries, suggested_country }
    },
  }
}
