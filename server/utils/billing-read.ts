import { HTTPError, type H3Event } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'
import { cloudflareEnv } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, assertRoleAllows, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { prepareServices, managedAdsRequirementsFrom } from '~/server/utils/organization-services'
import { strategyFromSubscription } from '~/server/utils/strategy-service'
import { getStripe, prepareOrganizationBillingScreen } from '~/server/utils/billing'
import { integrationsQuery, integrationsFromRows } from '~/server/utils/organization-integrations'
import { services as offers, billingServiceScreen, BUSINESS_PLAN_ID, isNewSalePlan } from '~/shared/billing-model'

/** Plan and billing for one organization, as the dashboard and the native account screen read it: one D1 batch, then the Stripe subscription. */
export async function readOrganizationBillingScreen(event: H3Event, organization: string | { slug: string }) {
  const env = cloudflareEnv(event)
  const plan = prepareOrganizationBillingScreen({ sql: BATCH_VIEWER.organization })
  const read = await readDashboardMemberResources(event, organization, plan.queries)
  await assertRoleAllows({ ...read.organization, permissions: { billing: ['read'] } })
  try {
    return { organization: read.organization, screen: await plan.read(read.rows, read.organization, env, useRuntimeConfig().app.buildId) }
  } catch (cause) {
    if (cause instanceof HTTPError) throw cause
    throw new HTTPError({ statusCode: 502, message: 'Plan and billing could not be read', data: { code: 'BILLING_SCREEN_UNAVAILABLE', field: 'billing' }, cause })
  }
}

/** Services, eligibility and the next permitted step share the screen's authorized read. */
export async function readOrganizationServices(event: H3Event, slug: string, requested: 'managed_ads' | 'strategy' | undefined, view: boolean) {
  const plan = prepareOrganizationBillingScreen({ sql: BATCH_VIEWER.organization })
  const integrations = integrationsQuery({ sql: BATCH_VIEWER.organization })
  const { db, env, organization, rows } = await readDashboardMemberResources(event, { slug }, [...plan.queries, integrations])
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  await assertRoleAllows({ ...organization, permissions: { billing: ['read'] } })
  try {
    const billingRows = rows.slice(0, plan.queries.length)
    const status = plan.status(billingRows, organization.id)
    const subscription = status.stripeSubscriptionId ? await getStripe(env, db).subscriptions.retrieve(status.stripeSubscriptionId, { expand: ['items.data.price.product', 'items.data.price.tiers'] }) : null
    const serviceRows = plan.services(billingRows)
    const agreements = prepareServices(organization.id).read(serviceRows)
    const strategy = strategyFromSubscription(subscription, serviceRows.some(row => row.service as string === 'strategy'))
    const services = { ...agreements, strategy }
    const requirements = requested === 'managed_ads' ? await managedAdsRequirementsFrom(env, status, subscription,
      integrationsFromRows(rows.at(-1)!.results).find(row => row.provider === 'google_ads') ?? null)
      : requested === 'strategy' ? { paid_plan: Boolean(status.stripeSubscriptionId && ['active', 'trialing'].includes(status.status ?? '')) } : null
    const can_update = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
    const screen = view && requested && requirements ? billingServiceScreen(requested, requirements, {
      on: Boolean(services[requested]), can_update, org_slug: organization.slug, subscription_status: status.status,
    }) : null
    const plan_review = screen?.next_action?.id === 'review_plan' ? await plan.read(billingRows, organization, env, useRuntimeConfig().app.buildId, subscription) : null
    const changes = plan_review?.billing.actions.changes.filter(change => requested === 'managed_ads' ? change.plan === BUSINESS_PLAN_ID : isNewSalePlan(change.plan)) ?? []
    const scopedReview = plan_review && changes.length ? { ...plan_review, billing: { ...plan_review.billing, actions: { ...plan_review.billing.actions, changes } } } : null
    if (plan_review && !scopedReview && screen) screen.next_action = null
    return { success: true, services, offers: offers(), ...(requested && requirements ? { requirements: { [requested]: requirements } } : {}),
      ...(screen ? { screen, plan_review: scopedReview, can_update } : {}),
    }
  } catch (cause) {
    if (cause instanceof HTTPError) throw cause
    throw new HTTPError({ statusCode: 502, message: 'Service status could not be read', data: { code: 'SERVICE_STATUS_UNAVAILABLE', field: 'services' }, cause })
  }
}
