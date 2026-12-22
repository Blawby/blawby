import { defineHandler, HTTPError } from 'nitro'
import { z } from 'zod'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { prepareStayHomesDocument, requireManager, stayAccessFor } from '~/server/domain/stays'
import { prepareAirbnbSyncChange } from '~/server/integrations/channex/airbnb-sync'
import { MAX_D1_BATCH_STATEMENTS, type BatchQuery } from '~/server/db'
import { prepareProductPublication, productPublicationWriteError } from '~/server/utils/product-management'
import { publishStayInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { activationTermsSchema } from '~/shared/catalog-screen'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { STAY_SETUP_MIN_PHOTOS } from '~/shared/stay-home-setup'
import { MAX_HOMES_QUOTE, executeWithinCapacity, homeActivationTerms, homesQuote, prepareHomesQuote } from '~/server/utils/billing'

/** Publish the named drafts using the same listing publication and Airbnb operations as their individual editors. */
export default defineHandler(async event => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a workspace' })
  const body = z.object({ terms: activationTermsSchema, product_ids: z.array(z.string().min(1)).min(1).max(MAX_HOMES_QUOTE) }).strict().safeParse(await readRequiredBody(event))
  if (!body.success || new Set(body.data.product_ids).size !== body.data.product_ids.length) throw new HTTPError({ statusCode: 422, statusMessage: 'Choose each listing once' })
  const homes = prepareStayHomesDocument(null)
  const quotePlan = prepareHomesQuote({ sql: BATCH_VIEWER.organization })
  const { env, db, organization, rows, userId } = await readDashboardMemberResources(event, { slug }, [...homes.queries, ...quotePlan.queries])
  const principal = memberAccessPrincipal(organization, { env, event })
  await assertOrganizationWideAccess(db, principal)
  const access = await stayAccessFor(principal)
  requireManager(access)
  const roster = new Map(homes.read(rows.slice(0, homes.queries.length)).map(home => [home.product_id, home]))
  const drafts = body.data.product_ids.map(id => {
    const home = roster.get(id)
    if (!home) throw new HTTPError({ statusCode: 404, statusMessage: 'Listing not found' })
    if (home.live) throw new HTTPError({ statusCode: 409, statusMessage: 'This listing is already live. Refresh the catalog.' })
    return home
  })
  const quote = await homesQuote(env, db, organization.id, drafts.length, rows.slice(homes.queries.length))
  if (!quote.adding.allowed) throw new HTTPError({ statusCode: 409, statusMessage: 'Review the business plan before turning on these listings' })
  const terms = homeActivationTerms(quote)
  if (Object.entries(body.data.terms).some(([key, value]) => terms[key as keyof typeof terms] !== value)) throw new HTTPError({ statusCode: 409, statusMessage: 'The quote changed. Review the current price before continuing.' })
  const listingIds = drafts.flatMap(home => home.airbnb_listings.map(listing => listing.listing_id))
  const publications = drafts.filter(home => !home.airbnb_listings.length)
  const writes: BatchQuery[] = []
  const locale = applicationLocale(event)
  // Every home that is not ready is named at once, by what it needs.
  const unready = { STAY_BOOKING_INCOMPLETE: [] as string[], STAY_PHOTOS_REQUIRED: [] as string[] }
  for (const home of publications) {
    const publication = await prepareProductPublication(db, { organizationId: organization.id, productId: home.product_id,
      published: true, actor: { actorId: userId }, env, locale }).catch((error: unknown) => {
      const code = error instanceof HTTPError ? (error.data as { code?: string } | undefined)?.code : undefined
      if (code !== 'STAY_BOOKING_INCOMPLETE' && code !== 'STAY_PHOTOS_REQUIRED') throw error
      unready[code].push(home.internal_name)
    })
    if (!publication) continue
    if (!publication.writes.length) throw new HTTPError({ statusCode: 409, statusMessage: 'The listing changed. Refresh the catalog.' })
    writes.push(...publication.writes)
  }
  const needs = ([['STAY_BOOKING_INCOMPLETE', 'cms.homes_need_nightly_price'], ['STAY_PHOTOS_REQUIRED', 'cms.homes_need_photos']] as const).filter(([code]) => unready[code].length)
  if (needs.length) throw new HTTPError({ statusCode: 409, data: { code: needs[0]![0] }, statusMessage: needs.map(([code, key]) =>
    platformText(locale, key, { homes: new Intl.ListFormat(locale).format(unready[code]), count: STAY_SETUP_MIN_PHOTOS })).join(' ') })
  const jobs = listingIds.length ? await prepareAirbnbSyncChange(env, db, organization.id, userId, { sync: listingIds.map(listing_id => ({ listing_id })) }) : null
  if (jobs) writes.push(...jobs.writes)
  if (writes.length + 1 > MAX_D1_BATCH_STATEMENTS) throw new HTTPError({ statusCode: 422, statusMessage: 'Choose fewer listings for this activation' })
  // Persist all publications and the accepted sync requests together before dispatching any jobs.
  try {
    await executeWithinCapacity(env, db, organization.id, writes, { operation: 'Turn on draft listings', action: 'publish them' })
  } catch (error) {
    throw productPublicationWriteError(error)
  }
  if (jobs) await jobs.dispatch()
  const updated_at = new Date().toISOString()
  for (const home of publications) {
    await publishStayInvalidation(env, { type: 'stay.changed', organization_id: organization.id, product_id: home.product_id, location_id: home.location_id, booking_id: null }, { updated_at })
  }
  return jsonResponse({ product_ids: body.data.product_ids, sync_requested: Boolean(listingIds.length) })
})
