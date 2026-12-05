import { accountScreenView } from '~/shared/account-screen'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { readAccountScreen, readAccountScreens } from '~/server/utils/account-screen'
import { parseHomesAdding } from '~/server/utils/billing'
import { stayAccessFor } from '~/server/domain/stays'
import { memberAccessPrincipal, assertRoleAllows, assertOrganizationWideAccess } from '~/server/utils/member-access'
import { getDashboardMemberContext, readOrganizationLocationIndex } from '~/server/utils/dashboard-context'
import { readDashboardAgenda } from '~/server/utils/dashboard-agenda-reader'
import { readDashboardConnectionsDocument } from '~/server/utils/dashboard-connections'
import { readDashboardBookingValue, readDashboardEarnings, readDashboardEarningsOverview, readDashboardPayoutsDocument } from '~/server/utils/dashboard-earnings'
import { readDashboardStayHomes } from '~/server/utils/dashboard-stay-homes'
import { readBusinessCalendar } from '~/server/utils/business-calendar'
import { readDashboardCalendarSettings } from '~/server/utils/dashboard-calendar-settings'
import { dashboardProductId, rendersProductArrival, rendersProductCreation, rendersStayHomeSetup, rendersWebsiteDocument, websiteBlogPost, websiteSocialPost } from '~/utils/dashboard-document'
import { defineHandler, HTTPError } from 'nitro'
import { setHeader } from 'nitro/h3'
import { readDashboardCatalogDocument } from '~/server/utils/dashboard-catalog'
import { dashboardBookingCalendar, readCalendarPlacePresence, readDashboardBookingDocument } from '~/server/utils/dashboard-bookings'
import { loadDashboardContext } from '~/server/utils/dashboard-context-service'
import { finalizeRequestMetrics, timeRequestPhase } from '~/server/utils/request-metrics'
import { readDashboardTodayDocument } from '~/server/utils/dashboard-today'
import { oncePerRequest } from '~/server/utils/request-scope'

/**
 * Which API reads this dashboard page answers from the documents its SSR batch
 * already read. A read this does not name goes to its route.
 */
function readsDocument(page: URL, resource: string, query: Record<string, unknown>, method: string, body: unknown): boolean {
  const path = page.pathname
  const panel = path.replace(/^\/dashboard\/[^/]+/, '')
  const params = Object.fromEntries(page.searchParams)
  if (method === 'POST') return resource === '/api/dashboard/stay-homes/setup' && body !== null && typeof body === 'object' && Object.keys(body).length === 0 && rendersStayHomeSetup(panel, params)
  if (method !== 'GET') return false
  const postDocument = Boolean(websiteSocialPost(panel)) && rendersWebsiteDocument(panel, params)
  return (/^\/api\/editor\/organizations\/[^/]+\/(?:locations\/[^/]+\/)?products\/[^/]+(?:\/availability)?$/.test(resource) && Boolean(dashboardProductId(panel)))
    || ((/^\/api\/organizations\/[^/]+\/members\/scheduling$/.test(resource) && query.view === 'assignment' || /^\/api\/messages\/listings\/[^/]+\/participants$/.test(resource)) && Boolean(dashboardProductId(panel)))
    || (resource === '/api/dashboard/locations' && (/^\/dashboard\/[^/]+\/locations(?:\/|$)/.test(path) && query.status !== 'all' || rendersProductCreation(panel, params)))
    || (/^\/api\/organizations\/[^/]+\/domains$/.test(resource) && /\/website\/preferences\/domains\/?$/.test(path))
    || (/^\/api\/editor\/organizations\/[^/]+\/locales$/.test(resource) && /\/website\/preferences\/localization\/?$/.test(path))
    || (/^\/api\/dashboard\/stay-homes\/[^/]+$/.test(resource) && rendersProductArrival(panel, params))
    || (/^\/api\/organizations\/[^/]+\/billing\/homes$/.test(resource) && /^\/dashboard\/[^/]+\/products\/[^/]+\/publication(?:\/|$)/.test(path))
    || resource === '/api/dashboard/agenda' || resource === '/api/dashboard/bookings/calendar'
    || (resource === '/api/dashboard/stay-homes' && query.view === 'calendar')
    || resource === '/api/dashboard/menu' || resource === '/api/dashboard/insights/overview'
    || /^\/api\/dashboard\/insights\/(?!marketing\/)[^/]+\/[^/]+$/.test(resource)
    || (resource === '/api/dashboard/payments' && ['overview', 'performance', 'payouts', 'booking_value'].includes(String(query.view)))
    || (resource === '/api/dashboard/newsletter' && /\/website\/newsletter\/?$/.test(path))
    || (resource === '/api/dashboard/settings' && (query.connections === '1' || query.view === 'website'))
    || (/^\/api\/editor\/organizations\/[^/]+\/media$/.test(resource) && /^\/dashboard\/[^/]+\/locations\/[^/]+\/photos\/?$/.test(path))
    || (/^\/api\/editor\/organizations\/[^/]+\/(?:reviews|blog\/[^/]+|posts|qa|locations\/[^/]+\/qa|pages\/[^/]+)$/.test(resource)
      && (!resource.endsWith('/blog/categories') || /\/website\/blog\/categories(?:\/|$)/.test(path) || Boolean(websiteBlogPost(panel))))
    || (postDocument && (resource === '/api/integrations/social-connections' || resource === '/api/dashboard/locations' && query.organization === 'true'
      || /^\/api\/editor\/organizations\/[^/]+\/posts\/[^/]+$/.test(resource)))
}

export default defineHandler(event => {
  if (!event.url.pathname.startsWith('/dashboard/')) return
  const routeSegments = event.url.pathname.split('/')
  const accountViews = routeSegments.flatMap((_, index) => {
    const view = accountScreenView(routeSegments.slice(0, index + 1).join('/'))
    return view ? [view] : []
  })
  event.context.dashboardDocumentProvider = {
    accountScreen: (path: string) => {
      const view = accountScreenView(path)
      if (!view) return undefined
      setHeader(event, 'cache-control', 'private, no-store')
      return oncePerRequest(event, `account-screen:${path}`, async () => {
        if (!accountViews.includes(view)) return finalizeRequestMetrics(event, 'account-screen-ssr', await readAccountScreen(event, view))
        const documents = await oncePerRequest(event, 'account-route-screens', () => readAccountScreens(event, accountViews))
        const document = documents.get(view)!
        if (document.status === 'rejected') throw document.reason
        return finalizeRequestMetrics(event, 'account-screen-ssr', document.value)
      })
    },
    read: (orgSlug: string, resource: string, query: Record<string, unknown>, request: { method?: string; body?: unknown } = {}) => {
      if (!readsDocument(event.url, resource, query, request.method ?? 'GET', request.body)) return undefined
      const key = JSON.stringify(Object.entries(query).sort(([left], [right]) => left.localeCompare(right)))
      return oncePerRequest(event, `dashboard-document:${orgSlug}:${resource}:${key}`, async () => {
        const website = event.context.dashboardWebsite as { settings: unknown; content: Map<string, unknown>; newsletter?: unknown } | undefined
        const homeId = /^\/api\/dashboard\/stay-homes\/([^/]+)$/.exec(resource)?.[1]
        if (homeId) {
          const { env, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
          const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
          const home = event.context.dashboardStayHome as { organization_id: string; product_id: string; read: () => unknown } | undefined
          if (home?.organization_id !== organization.id || home.product_id !== decodeURIComponent(homeId)) throw new HTTPError({ statusCode: 404, message: 'Arrival guide was not read for this document' })
          return { home: home.read(), manage: access.manage }
        }

        if (/^\/api\/dashboard\/insights\/(?!marketing\/)[^/]+\/[^/]+$/.test(resource)) {
          const { organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
          const detail = event.context.dashboardInsightsDetail as { slug: string; resource: string; value: unknown } | undefined
          if (detail?.slug !== organization.slug || detail.resource !== resource) throw new HTTPError({ statusCode: 500, message: 'Insights page was not read for this document' })
          return detail.value
        }
        switch (resource) {
          case '/api/dashboard/stay-homes/setup': {
            const { env, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
            const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
            if (!access.manage) throw new HTTPError({ statusCode: 403, message: 'Only managers can add a home' })
            const setup = event.context.dashboardHomeSetup as { organization_id: string; read: () => unknown } | undefined
            if (setup?.organization_id !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Home setup was not read for this document' })
            return setup.read()
          }
          case '/api/dashboard/agenda':
            return readDashboardAgenda(event, query, orgSlug)
          case '/api/dashboard/bookings/calendar':
            if (query.view === 'screen') return readBusinessCalendar(event, query.path, orgSlug)
            if (query.view === 'settings' && typeof query.path === 'string') {
              const { document, documents, location_editor } = await readDashboardCalendarSettings(event, query.path, orgSlug)
              return query.bundle === 'true' ? { documents, location_editor } : document
            }
            if (query.view === 'scope') return readCalendarPlacePresence(event, query, orgSlug)
            if (query.unit !== 'nights' && query.unit !== 'slot') throw new HTTPError({ statusCode: 400, message: 'Calendar unit is required' })
            return dashboardBookingCalendar(event, query, orgSlug)
          case '/api/dashboard/stay-homes':
            return readDashboardStayHomes(event, orgSlug, true)
          case '/api/dashboard/menu':
          case '/api/dashboard/insights/overview': {
            const { organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
            const context = event.context[resource.endsWith('/menu') ? 'dashboardMenuDocument' : 'dashboardInsightsOverview'] as { slug: string; days?: string; value: unknown } | undefined
            if (context?.slug !== organization.slug) throw new HTTPError({ statusCode: 500, message: 'Dashboard overview was not read for this document' })
            if (resource.endsWith('/overview') && String(query.days ?? '7') !== context.days) throw new HTTPError({ statusCode: 400, message: 'Insights range does not match this document' })
            return resource.endsWith('/menu') && query.view === 'screen' ? (context.value as { screen: CatalogScreenDocument }).screen : context.value
          }
          case '/api/dashboard/payments':
            if (query.view === 'booking_value') return readDashboardBookingValue(event, query, orgSlug)
            if (query.view === 'overview') return readDashboardEarningsOverview(event, query, orgSlug)
            if (query.view === 'payouts') return readDashboardPayoutsDocument(event, orgSlug, query)
            if (query.view !== 'performance') throw new HTTPError({ statusCode: 400, message: 'Earnings performance is required' })
            return readDashboardEarnings(event, query, orgSlug)
          case '/api/integrations/social-connections': {
            const { env, db, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
            const scope = event.context.dashboardPostScope as { organization_id: string; location_id: string | null } | undefined
            if (query.locationId !== undefined && typeof query.locationId !== 'string') throw new HTTPError({ statusCode: 400, message: 'Invalid publishing scope' })
            const locationId = typeof query.locationId === 'string' && query.locationId ? query.locationId : null
            if (scope?.organization_id !== organization.id || scope.location_id !== locationId || query.organizationId !== undefined && query.organizationId !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Publishing scope was not read for this document' })
            if (locationId === null) await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
            if (!website?.content.has('post-connections')) throw new HTTPError({ statusCode: 404, message: 'Publishing destinations were not read for this document' })
            return website.content.get('post-connections')
          }
          case '/api/dashboard/locations': {
            const { organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
            if (query.view === 'editor') {
              const location = event.context.dashboardLocation as { organization_id: string; resource: { location: { location: { slug: string } } } } | undefined
              if (location?.organization_id !== organization.id || location.resource.location.location.slug !== query.location_slug) throw new HTTPError({ statusCode: 404, message: 'Location was not read for this document' })
              return location.resource
            }
            const index = event.context.dashboardLocations as { organization_id: string; include_inactive: boolean; locations: unknown[] } | undefined
            if (query.organization === 'true' && (query.status === 'all') === index?.include_inactive && index?.organization_id === organization.id) return readOrganizationLocationIndex(organization, index.locations)
            const product = event.context.dashboardProduct as { organization_id: string; resource: { locations: unknown[] } } | undefined
            if (query.organization === 'true' && query.status === 'all' && product?.organization_id === organization.id) return readOrganizationLocationIndex(organization, product.resource.locations)
            const locations = query.organization === 'true' && query.status !== 'all' ? website?.content.get('post-locations') : null
            if (!Array.isArray(locations)) throw new HTTPError({ statusCode: 404, message: 'Locations were not read for this document' })
            return readOrganizationLocationIndex(organization, locations)
          }
          case '/api/dashboard/newsletter': {
            const { organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
            await assertRoleAllows({ ...organization, permissions: { settings: ['read'] } })
            if (!website?.newsletter) throw new HTTPError({ statusCode: 500, message: 'Newsletter settings were not read for this document' })
            return website.newsletter
          }
          case '/api/dashboard/settings':
            if (query.view === 'website') {
              const { env, db, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
              await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
              if (!website?.settings) throw new HTTPError({ statusCode: 500, message: 'Website settings were not read for this document' })
              return website.settings
            }
            return readDashboardConnectionsDocument(event, orgSlug)
          default:
            if (/^\/api\/organizations\/[^/]+\/billing\/homes$/.test(resource)) {
              const { env, db, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
              await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
              const quote = event.context.dashboardHomesQuote as { organization_id: string; adding: number; read: () => Promise<unknown> } | undefined
              if (resource !== `/api/organizations/${organization.id}/billing/homes` || quote?.organization_id !== organization.id || quote.adding !== parseHomesAdding(query.adding)) throw new HTTPError({ statusCode: 404, message: 'Home cost was not read for this document' })
              return await timeRequestPhase(event, 'stripe_quote', () => quote.read())
            }
            if (/^\/api\/organizations\/[^/]+\/domains$/.test(resource)) {
              const { env, db, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
              await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
              const domains = event.context.dashboardDomains as { organization_id: string; resource: unknown } | undefined
              if (resource !== `/api/organizations/${organization.id}/domains` || domains?.organization_id !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Domains were not read for this document' })
              return domains.resource
            }
            if (resource.startsWith('/api/editor/') || /^\/api\/organizations\/[^/]+\/members\/scheduling$/.test(resource)
              || /^\/api\/messages\/listings\/[^/]+\/participants$/.test(resource)) {
              const { env, db, organization } = await getDashboardMemberContext(event, { organizationSlug: orgSlug })
              const prefix = `/api/editor/organizations/${organization.id}/`
              if (resource === `${prefix}locales` && query.view === 'progress') {
                await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
                const locales = event.context.dashboardLocales as { organization_id: string; resource: unknown } | undefined
                if (locales?.organization_id !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Languages were not read for this document' })
                return locales.resource
              }

              const location = event.context.dashboardLocation as { organization_id: string; resource: { location: { location: { id: string } }; gallery?: unknown } } | undefined
              if (resource === `${prefix}media` && location?.organization_id === organization.id && query.owner_type === 'business_location'
                && query.owner_id === location.resource.location.location.id && query.slot === 'gallery' && query.limit === '100' && location.resource.gallery) return location.resource.gallery

              const product = event.context.dashboardProduct as { organization_id: string; product_id: string; path: string; resource: { member_options?: unknown; listing_access?: unknown; schedule?: { location_id: string; rules: unknown } } } | undefined
              if (product?.organization_id === organization.id) {
                if (resource === `${prefix}${product.path}`) return product.resource
                if (resource === `/api/messages/listings/${encodeURIComponent(product.product_id)}/participants`
                  && query.organization_id === organization.id && product.resource.listing_access) return product.resource.listing_access
                if (resource === `/api/organizations/${organization.id}/members/scheduling` && query.view === 'assignment' && product.resource.member_options) return product.resource.member_options
                if (resource === `${prefix}products/${encodeURIComponent(product.product_id)}/availability`
                  && product.resource.schedule && product.resource.schedule.location_id === query.location_id) return { success: true, rules: product.resource.schedule.rules }
              }
              const content = resource.startsWith(prefix) ? website?.content.get(resource.slice(prefix.length)) : null
              if (!content) throw new HTTPError({ statusCode: 404, message: 'Website content was not read for this document' })
              return content
            }
            throw new HTTPError({ statusCode: 500, message: 'Dashboard document resource is unavailable' })
        }
      })
    },
    context: (orgSlug: string) => oncePerRequest(event, `dashboard-context:${orgSlug}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-context-ssr', await loadDashboardContext(event, { orgSlug }))
    }),
    catalog: (orgSlug: string, query?: Record<string, unknown>) => oncePerRequest(event, `dashboard-catalog:${orgSlug}:${JSON.stringify(query)}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-catalog-ssr', await readDashboardCatalogDocument(event, orgSlug, query))
    }),
    today: (orgSlug: string) => readDashboardTodayDocument(event, orgSlug),
    booking: (orgSlug: string, bookingId: string) => oncePerRequest(event, `dashboard-reservation:${orgSlug}:${bookingId}`, async () => {
      setHeader(event, 'cache-control', 'private, no-store')
      return finalizeRequestMetrics(event, 'dashboard-reservation-ssr', await readDashboardBookingDocument(event, { orgSlug, bookingId }))
    }),
  }
})
