import type { CurrencyCode } from '~/shared/currencies'
import { stayWeekendAdjustment, stayWeekendPrice, type StayCalendarRules } from '~/shared/bookings'
import { applicationLocale } from '~/server/utils/localization'
import { prepareCalendarCapabilities } from '~/server/utils/dashboard-context-service'
import { ChannexConnection, prepareChannexStatus } from '~/server/integrations/channex/channel-connection'
import type { CloudflareEnv } from '~/server/utils/auth'
import { HTTPError } from 'nitro'
import { dashboardOrgQueryParam } from '~/server/utils/dashboard-context'
import type { H3Event } from 'nitro'
import { readDashboardMemberResources, type DashboardOrganizationRow } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import type { BatchQuery } from '~/server/db'
import { prepareStayHomeCards, prepareStayHomesDocument, stayAccessFor } from '~/server/domain/stays'

import { platformText } from '~/shared/platform-locales'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { productEditorPath } from '~/server/utils/dashboard-links'
import { prepareStayHomeSetupDraft } from '~/server/utils/stay-home-setup-draft'

/**
 * Released Swift home documents display the former amount in their pricing editor. A save answers with the amount it `submitted` when that is the
 * amount the stored percent was made from: the app compares the two and calls the save failed when they differ by the percent's rounding.
 */
export function dashboardStayHome<T extends { calendar_rules: StayCalendarRules | null; base_price_minor: number | null; currency: CurrencyCode }>(home: T, submitted?: unknown) {
  const adjustment = home.calendar_rules?.weekend_adjustment_percent
  if (adjustment === undefined) return home
  const kept = typeof submitted === 'number' && home.base_price_minor && stayWeekendAdjustment(home.base_price_minor, submitted) === adjustment
  return {
    ...home, calendar_rules: { ...home.calendar_rules, weekend_price_minor: kept ? submitted : stayWeekendPrice(home.base_price_minor, adjustment, home.currency) },
  }
}

// The places to stay this caller may see, with their stay rules and base price.
export async function readDashboardStayHomes(event: H3Event, orgSlug?: string, calendar = false) {
  const plan = prepareDashboardStayHomes({ calendar, locale: applicationLocale(event) })
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const { env, organization, userId, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const result = await plan.read(rows, organization, { env, userId })
  return { ...result, homes: result.homes.map(home => dashboardStayHome(home)) }
}

export function prepareDashboardStayHomes({ calendar = false, locale = 'en' }: { calendar?: boolean; locale?: string } = {}) {
  const homes = prepareStayHomesDocument(null)
  if (!calendar) return prepareDashboardHomeSetup(homes, locale)
  const connection = prepareChannexStatus({ sql: BATCH_VIEWER.organization })
  const capabilities = prepareCalendarCapabilities({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, locale)
  return { queries: [...homes.queries, ...connection.queries, capabilities.query], async read(rows: D1Result[], organization: DashboardOrganizationRow, context?: { env: CloudflareEnv; userId: string }) {
    const manage = await roleAllows({ ...organization, permissions: { operations: ['update'] } })
    const values = homes.read(rows)
    let airbnb = null
    if (manage && organization.vertical === 'lodging' && !values.length) {
      if (!context) throw new Error('The empty homes calendar requires its provider context')
      airbnb = await new ChannexConnection(context.env.DB, context.env, organization.id, context.userId).status(connection.read(rows.slice(homes.queries.length, -1)))
    }
    return { calendar: capabilities.read(rows.at(-1)!), homes: values, manage, airbnb, first_home_setup: null, resume_home_setup: null }
  } }
}

export function prepareDashboardCatalogHomes(cardsOnly: boolean, locale: string, page?: Parameters<typeof prepareStayHomeCards>[0], showSetup = true) {
  const homes = cardsOnly ? prepareStayHomeCards(page) : prepareStayHomesDocument(null)
  return prepareDashboardHomeSetup<ReturnType<typeof homes.read>[number]>(homes, locale, showSetup)
}

function prepareDashboardHomeSetup<T>(homes: { queries: BatchQuery[]; read(rows: D1Result[]): T[] }, locale: string, showSetup = true) {
  const draft = showSetup ? prepareStayHomeSetupDraft({ sql: BATCH_VIEWER.organization }, { sql: BATCH_VIEWER.member }) : null
  const plan = showSetup ? prepareOrganizationPlan({ sql: BATCH_VIEWER.organization }) : null
  return { queries: [...homes.queries, ...draft && plan ? [draft.query, plan.query] : []], async read(rows: D1Result[], organization: DashboardOrganizationRow, _context?: { env: CloudflareEnv; userId: string }) {
    const manage = await roleAllows({ ...organization, permissions: { operations: ['update'] } })
    const listed = homes.read(rows)
    if (!draft || !plan) return { homes: listed, manage, first_home_setup: null, resume_home_setup: null }
    return stayHomeSetup(organization, listed, manage, manage ? draft.read(rows[homes.queries.length]!) : null,
      manage && getPlanEntitlements(plan.read(rows[homes.queries.length + 1]!, organization.id)).channel_sync === true, locale)
  } }
}

function stayHomeSetup<T>(organization: DashboardOrganizationRow, homes: T[], manage: boolean,
  draft: ReturnType<ReturnType<typeof prepareStayHomeSetupDraft>['read']>, canConnect: boolean, locale: string) {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const needsFirstHome = manage && organization.vertical === 'lodging' && organization.onboarding_status === 'active' && homes.length === 0
  const manualSetupTo = `${productEditorPath(organization.slug, 'new')}?kind=stay&setup=guided`
  const resume_home_setup = draft ? { label: t('continue_your_listing'), detail: [draft.answers.address, draft.answers.city].filter(value => typeof value === 'string' && value.trim()).join(' · ') || t('pick_up_where_you_left_off'), to: manualSetupTo } : null
  const first_home_setup = needsFirstHome
    ? {
        title: t('how_would_you_like_to_add_a_home'),
        manual: resume_home_setup ?? { label: platformText(locale, 'cms_metadata.today.add_your_first_home'), detail: t('start_with_the_location_and_listing_details'), to: manualSetupTo },
        airbnb: { label: t('import_from_airbnb'), detail: t(canConnect ? 'choose_the_listings_to_bring_over' : 'choose_the_listings_to_bring_over_airbnb_sync_requires_business'),
          to: `/dashboard/${encodeURIComponent(organization.slug)}/integrations/airbnb`, can_connect: canConnect },
      }
    : null
  return { homes, manage, first_home_setup, resume_home_setup }
}
