import { HTTPError, type H3Event } from 'nitro'
import { getQuery, readBody } from 'nitro/h3'
import { z } from 'zod'
import { isOfferingSetupPath, offeringReturnTo, offeringSetupAnswer, withOfferingReturnTo, type OfferingSetupResponse } from '~/shared/offering-setup'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareOfferingSetup } from '~/server/utils/offering-setup'
import { firstExperienceSetup } from '~/server/utils/experience-setup'
import { firstMenuSetup } from '~/server/utils/first-menu-setup'
import { firstPracticeAreaSetup } from '~/server/utils/practice-area-setup'
import { assertOrganizationWideAccess, assertRoleAllows, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'

const scope = z.object({ location_id: z.string().min(1).optional(), product_id: z.string().min(1).optional(), step: z.string().min(1).optional(), return_to: z.string().max(2048).optional() })

/** One step of a first-offering guide: read with GET, answered with POST. The API and the dashboard document both read it here. */
export async function runOfferingSetup(event: H3Event, query: Record<string, unknown> = getQuery(event)): Promise<{ response: OfferingSetupResponse; organization: { id: string; slug: string; default_currency: string } }> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const plan = prepareOfferingSetup()
  const { db, env, organization, userId, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  if (organization.onboarding_status !== 'active' || organization.status === 'suspended') {
    throw new HTTPError({ statusCode: 404, statusMessage: 'Offering setup is unavailable for this website', data: { code: 'OFFERING_SETUP_UNAVAILABLE', field: 'organization_id' } })
  }
  if (event.req.method !== 'GET' && event.req.method !== 'POST') throw new HTTPError({ statusCode: 405, statusMessage: 'Method not allowed' })
  const parsed = scope.safeParse(query)
  if (!parsed.success) throw new HTTPError({ statusCode: 400, statusMessage: 'Invalid offering setup location or step' })
  const submission = event.req.method === 'POST' ? offeringSetupAnswer.safeParse(await readBody(event)) : null
  if (submission && !submission.success) throw new HTTPError({ statusCode: 400, statusMessage: 'Invalid offering setup answer' })
  const answer = submission?.data ?? null
  const requested = parsed.data.step ?? answer?.step
  const principal = memberAccessPrincipal(organization, { env, event })
  await assertOrganizationWideAccess(db, principal)
  await assertRoleAllows({ ...principal, permissions: { products: [answer ? 'create' : 'read'] } })
  if (answer) await assertRoleAllows({ ...principal, permissions: { products: ['update'] } })
  const exitTo = offeringReturnTo(parsed.data.return_to, organization.slug)
  if (parsed.data.return_to !== undefined && !exitTo) throw new HTTPError({ statusCode: 400, statusMessage: 'Invalid offering setup return destination' })
  const context = { db, env, organizationId: organization.id, orgSlug: organization.slug, actorId: userId, locale, t, principal, exitTo, read: plan.read(rows) }
  const response = await (async () => {
    switch (organization.vertical) {
      case 'restaurant': return firstMenuSetup(context, parsed.data.location_id, requested, answer)
      case 'experience': return firstExperienceSetup(context, requested, answer)
      case 'service': return firstPracticeAreaSetup(context, parsed.data.product_id, requested, answer)
      default: throw new HTTPError({ statusCode: 404, statusMessage: 'Offering setup is unavailable for this business type', data: { code: 'OFFERING_SETUP_UNAVAILABLE', field: 'vertical' } })
    }
  })()
  // A guide opened from another screen keeps that screen as its way out through every step.
  const kept = (path: string) => exitTo && isOfferingSetupPath(path.split(/[?#]/, 1)[0]!) ? withOfferingReturnTo(path, exitTo) : path
  return { organization: { id: organization.id, slug: organization.slug, default_currency: organization.default_currency },
    response: 'to' in response ? { ...response, to: kept(response.to) } : { ...response, back_to: kept(response.back_to) } }
}
