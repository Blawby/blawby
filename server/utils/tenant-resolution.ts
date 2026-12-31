import { localPartsAt } from '~/utils/timezone'
import { PUBLIC_CACHE_REVISION_SQL, publicCacheRevision, readCachedHtml } from '~/server/utils/edge-cache'
import { HTTPError } from 'nitro';
import type { H3Event } from 'nitro';
import { getCookie, getQuery, redirect, setResponseHeader } from 'nitro/h3';
import { executeBatch, queryFirst, type BatchQuery, type DbClient } from "~/server/db";
import { TENANT_TYPES, normalizedPath } from "~/server/utils/tenant-routing";
import { cloudflareEnv, readRequiredBody } from "../utils/api-response";
import {
  DASHBOARD_SEGMENTS,
  environmentTenantAliasSlug,
  hostnameOf,
  isPlatformHost,
  platformHostname,
  usesTenantHeader,
} from "../utils/tenant-hosts";
import { clearPreviewAuthorization, previewSecretOf, PREVIEW_COOKIE_NAME, PREVIEW_TOKEN_QUERY, PUBLIC_WEBSITE_QUERY, resolvePreviewAuthorization } from "../utils/preview-token";
import { hasPublicLocationPages, PLATFORM_THEME_IDS, resolvePublicSite } from "~/utils/site-routing";
import { organizationSocialMediaFromJson } from '~/server/utils/public-social-image'
import { resolveOrganizationFontPreset } from '~/shared/organization-fonts'
import { parseSitePalette, resolveSitePalette } from '~/shared/site-palette'
import { parseSiteRecipe } from '~/shared/site-recipe'
import { LOGO_SLOTS, ORIGINAL_LOGO_PRESENTATION, parseLogoPresentation, type SiteLogo } from '~/shared/media-placement-contract'
import { pageRepresentationQuery, publicTenantPageSql } from '~/server/utils/content/pages'
import { normalizeTenantPagePath } from '~/utils/tenant-page-blocks'
import { buildLoginUrl } from '~/shared/auth/return-target'
import { type CloudflareEnv, dashboardSessionUserQuery, getAuthSession, type DashboardAuthRead } from '~/server/utils/auth'
import { dashboardOrganizationFrom, getDashboardSession, readDashboardMembership } from '~/server/utils/dashboard-context'
import type { prepareDashboardPanes } from '~/server/utils/dashboard-first-paint'
import { prepareDashboardWorkspaceAccess, readDashboardWorkspaceAccess } from '~/server/utils/dashboard-context-service'
import { membershipBySlugQuery, BATCH_VIEWER, withViewer } from '~/server/utils/member-access'
import { requestNow } from '~/server/utils/request-scope'
import { prepareToday } from '~/server/domain/today'
import { staffAccessWritesEnabled } from '~/server/domain/listing-access'
import { readDashboardTodayDocument, todayRange } from '~/server/utils/dashboard-today'
import { applicationLocale, readPublicSourceLocale, sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { preparePublicLocationDocument, type PublicLocationDocument } from '~/server/utils/public-route'
import { preparePublicAuthoredPage, prepareRecentlyViewedProducts } from '~/server/utils/public-tenant-pages'
import { preparePublicInquiryForm } from '~/server/domain/form-questions'
import { prepareDashboardCatalog, prepareCatalogDocumentContext } from '~/server/utils/dashboard-catalog'
import { setDashboardSocketScope } from '~/server/utils/dashboard-socket-scope'
import { publicBaseColumns, publicTenantVisibilitySql, seedPublicBase, type PublicBase } from '~/server/utils/public-base'
import { PUBLIC_CONFIG_COLUMNS, type PublicConfigRow } from '~/server/utils/organization-config'
import { prepareBookingCreation, preparePublicTimedQuote, timedBookingConversationId, type PublicTimedQuoteRead } from '~/server/domain/product-bookings'
import { preparePublicProductAvailability, type PublicAvailabilityRead } from '~/server/utils/public-session-booking'
import { preparePaymentHandoff, preparePaymentReturn } from '~/server/domain/payments/intent'
import { prepareGuestBookingReceipt, type GuestReceiptRead } from '~/server/utils/guest-booking-receipt'
import { readBearerToken } from '~/server/utils/reservation-cancel-token'
import { splitLocalePrefix } from '~/utils/tenant-locale-path'
import { isPublicWebsite } from '~/shared/onboarding-flow'
import { platformLocale } from '~/shared/platform-locales'
import { publicLocalizationsQuery, type StoredPublicLocalizationRow } from '~/server/utils/public-localization'
import { preparePublicShellRows, publicDocumentCollectionKind, type PublicDocumentShell } from '~/server/utils/public-shell-query'
import { isRecord } from '~/server/utils/type-guards'
import { readAnalyticsConsent } from '~/utils/zaraz-consent'
import type { PaymentAccount } from '~/utils/stripe-client'
import { paymentsStripeKeys } from '~/server/utils/stripe-connect'
import { openPaymentReturnDocument, paymentReturnDocumentGuard, sealPaymentReturnDocument, type AuthorizedPaymentReturnDocument } from '~/server/utils/payment-return-document'

interface TenantRow extends Omit<PublicBase['organization'], 'theme_id' | 'name'>, Omit<PublicConfigRow, 'default_currency'> {
  id: string;
  public_cache_revision: string | null;
  theme_id: string | null;
  subdomain: string;
  status: string;
  onboarding_status: string;
  canonical_domain: string | null;
  name: string;
  brand_description: string | null;
  media_json: string;
  vertical: string | null;
  timezone: string;
  facebook_page_id: string | null;
  instagram_username: string | null;
  privacy_policy: number;
  terms_policy: number;
  acceptable_use_policy: number;
  font_preset: unknown;
  font_preset_type: string | null;
  palette: string | null;
  source_locale_rows: string;
  published_locales: string;
  payment_account: string | null;
  platform_privacy_locales: string;
}

const TENANT_MEDIA_SELECT_SQL = `(SELECT COALESCE(json_group_array(json_object(
  'asset_id', ordered.asset_id, 'slot', ordered.slot, 'public_url', ordered.public_url,
  'thumbnail_url', ordered.thumbnail_url, 'kind', ordered.kind, 'mime_type', ordered.mime_type,
  'width', ordered.width, 'height', ordered.height, 'presentation', json(ordered.presentation_json)
)), json('[]')) FROM (
  SELECT mp.asset_id, mp.slot, ma.public_url, ma.thumbnail_url, ma.kind, ma.mime_type, ma.width, ma.height, mp.presentation_json, mp.id
  FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.status = 'active'
  WHERE mp.organization_id = o.id AND mp.owner_type = 'organization' AND mp.owner_id = o.id AND mp.status = 'active'
  ORDER BY mp.slot, mp.sort_order, mp.id
) ordered)`

const TENANT_SELECT_SQL = `SELECT ${publicBaseColumns('o')},
             ${PUBLIC_CACHE_REVISION_SQL} AS public_cache_revision, o.subdomain, o.status, o.onboarding_status,
             ${TENANT_MEDIA_SELECT_SQL} AS media_json, o.timezone,
             (SELECT json_object('stripe_account_id', account.stripe_account_id, 'livemode', account.livemode)
               FROM stripe_connected_accounts account WHERE account.organization_id = o.id AND account.status = 'ready') AS payment_account,
             (SELECT json_group_array(json_object('id', src.id, 'organization_id', src.organization_id,
               'locale', src.locale, 'label', src.label, 'is_source', src.is_source, 'status', src.status,
               'created_at', src.created_at, 'updated_at', src.updated_at))
               FROM (${sourceLocaleQuery({ sql: 'o.id' }).query}) src) AS source_locale_rows,
             (SELECT json_group_array(locale) FROM (SELECT locale FROM organization_locales
               WHERE organization_id = o.id AND is_source = 0 AND status = 'published' ORDER BY locale)) AS published_locales,
             (SELECT json_group_array(v.locale) FROM organization platform
                JOIN content_documents p ON p.organization_id = platform.id AND p.kind = 'page' AND p.row_role = 'root' AND p.path = '/policies/privacy'
                JOIN content_documents v ON v.root_id = p.id AND v.row_role = 'representation'
                JOIN organization_locales l ON l.organization_id = platform.id AND l.locale = v.locale AND l.status = 'published' AND l.is_source = 0
               WHERE platform.theme_id IN (${PLATFORM_THEME_IDS.map(id => `'${id}'`).join(', ')})) AS platform_privacy_locales,
             (SELECT i.target_id FROM organization_integrations i WHERE i.organization_id = o.id AND i.provider = 'facebook') AS facebook_page_id,
             (SELECT i.target_name FROM organization_integrations i WHERE i.organization_id = o.id AND i.provider = 'instagram') AS instagram_username,
             EXISTS (SELECT 1 FROM content_documents d WHERE d.organization_id = o.id AND d.kind = 'page' AND d.row_role = 'root' AND d.path = '/policies/privacy' AND ${publicTenantPageSql('d')}) AS privacy_policy,
             EXISTS (SELECT 1 FROM content_documents d WHERE d.organization_id = o.id AND d.kind = 'page' AND d.row_role = 'root' AND d.path = '/policies/terms' AND ${publicTenantPageSql('d')}) AS terms_policy,
             EXISTS (SELECT 1 FROM content_documents d WHERE d.organization_id = o.id AND d.kind = 'page' AND d.row_role = 'root' AND d.path = '/policies/acceptable-use' AND ${publicTenantPageSql('d')}) AS acceptable_use_policy,
             ${PUBLIC_CONFIG_COLUMNS}`

function tenantSelectFor(_event: H3Event) {
  return { query: TENANT_SELECT_SQL, params: [] as unknown[] }
}

async function readTenantFromHost(event: H3Event, db: DbClient, canonicalDomain: string, selection: string, parameters: string[], servedHere?: { sql: string; params: unknown[] }) {
  const read = tenantSelectFor(event)
  const host = { query: `${read.query}, ${canonicalDomain} AS canonical_domain ${selection} LIMIT 1`, params: [...read.params, ...parameters] }
  if ((event.url.searchParams.has(PREVIEW_TOKEN_QUERY) || getCookie(event, PREVIEW_COOKIE_NAME))
    && !(event.url.pathname === '/api/public/products' && event.url.searchParams.get('recently_viewed') === 'true')) {
    return queryFirst<TenantRow>(db, host.query, host.params)
  }

  const authorized = { query: `SELECT o.id ${selection}
    AND ${publicTenantVisibilitySql('o', false)} LIMIT 1`, params: parameters }
  const tenantScope = { query: `(${authorized.query})`, params: authorized.params }
  const path = normalizedPath(event.url.pathname)
  if (event.method === 'POST') {
    const bookingSlug = /^\/api\/public\/products\/([a-zA-Z0-9_-]+)\/book$/.exec(path)?.[1]
    const returnPaymentId = /^\/api\/public\/payments\/([a-f0-9-]+)\/return$/.exec(path)?.[1]
    if (bookingSlug || returnPaymentId) {
      let body: Record<string, unknown>
      try {
        const value = await readRequiredBody<unknown>(event)
        if (!isRecord(value)) throw new HTTPError({ statusCode: 400, message: 'Invalid request body' })
        body = value
      } catch (error) {
        event.context.checkoutBodyError = error
        return queryFirst<TenantRow>(db, host.query, host.params)
      }
      event.context.checkoutBody = body
      if (bookingSlug) {
        const idempotencyKey = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : ''
        const organizationId = typeof body.organization_id === 'string' && body.organization_id.length <= 200 ? body.organization_id : ''
        const replay = organizationId && idempotencyKey.length > 0 && idempotencyKey.length <= 200
          ? { organizationId, threadId: await timedBookingConversationId(organizationId, idempotencyKey) } : undefined
        const plan = prepareBookingCreation(tenantScope, { slug: bookingSlug, body, idempotencyKey, replay }, null, false)
        const [hostRows, ...rows] = await executeBatch(db, [host, ...plan.queries], { operation: 'Read public booking creation facts' })
        const tenant = hostRows?.results[0] as TenantRow | undefined
        if (tenant && isPublicWebsite(tenant)) {
          event.context.bookingCreation = { slug: bookingSlug, facts: plan.read(rows) }
        }
        return tenant ?? null
      }
      if (returnPaymentId && typeof body.claim === 'string') {
        if (typeof body.receipt_context === 'string') {
          const env = cloudflareEnv(event)
          const document = await openPaymentReturnDocument(env.BETTER_AUTH_SECRET, event.url.host, returnPaymentId, body.claim, body.receipt_context)
          if (document && document.language.locale === body.locale) {
            const session = await getAuthSession(event, env)
            if (session?.user.id === document.payment.buyer_user_id) {
              event.context.authorizedPaymentReturn = { ...document, userId: session.user.id,
                guard: paymentReturnDocumentGuard(authorized, document) } satisfies AuthorizedPaymentReturnDocument
              return null
            }
          }
        }
        const plan = await preparePaymentReturn(tenantScope, returnPaymentId, body.claim)
        const [hostRows, paymentRows] = await executeBatch(db, [host, plan], { operation: 'Read public payment return' })
        const tenant = hostRows?.results[0] as TenantRow | undefined
        if (tenant && isPublicWebsite(tenant)) {
          event.context.paymentReturn = { paymentId: returnPaymentId, plan, row: paymentRows?.results[0] }
        }
        return tenant ?? null
      }
    }
  }
  if (event.method !== 'GET') return queryFirst<TenantRow>(db, host.query, host.params)

  const paymentId = /^\/api\/public\/payments\/([a-f0-9-]+)$/.exec(path)?.[1]
  const claim = getQuery(event).claim
  if (paymentId && typeof claim === 'string') {
    const plan = await preparePaymentHandoff(tenantScope, paymentId, claim)
    const [hostRows, paymentRows] = await executeBatch(db, [host, plan], { operation: 'Read checkout handoff' })
    const tenant = hostRows?.results[0] as TenantRow | undefined
    if (tenant && isPublicWebsite(tenant)) {
      event.context.paymentHandoff = { paymentId, plan, row: paymentRows?.results[0] }
    }
    return tenant ?? null
  }
  const receiptPath = /^\/api\/public\/booking-requests\/((?:[a-zA-Z0-9_:-]|%3[aA])+)$/.exec(path)?.[1]
  const token = receiptPath && readBearerToken(event.req.headers.get('authorization'))
  if (receiptPath && token) {
    const requestId = decodeURIComponent(receiptPath)
    const queryLocale = getQuery(event).locale
    const locale = typeof queryLocale === 'string' ? queryLocale : undefined
    const plan = await prepareGuestBookingReceipt(tenantScope, requestId, token, locale)
    const [hostRows, ...rows] = await executeBatch(db, [host, ...plan.queries], { operation: 'Read guest booking receipt' })
    const tenant = hostRows?.results[0] as TenantRow | undefined
    if (tenant && isPublicWebsite(tenant)) {
      event.context.guestReceipt = { requestId, locale, plan, rows } satisfies GuestReceiptRead
    }
    return tenant ?? null
  }

  if (path === '/api/public/products' && getQuery(event).recently_viewed === 'true'
    && readAnalyticsConsent(event.req.headers.get('cookie') ?? '') === 'accepted') {
    const plan = prepareRecentlyViewedProducts(tenantScope, getQuery(event), event.req.headers.get('cookie') ?? '')
    const [hostRows, ...rows] = await executeBatch(db, [host, ...plan.queries], { operation: 'Read tenant and recently viewed products' })
    const tenant = hostRows?.results[0] as TenantRow | undefined
    if (tenant && isPublicWebsite(tenant)) event.context.recentlyViewedProducts = { plan, rows }
    return tenant ?? null
  }

  const availabilitySlug = /^\/api\/public\/products\/([a-zA-Z0-9_-]+)\/availability$/.exec(path)?.[1]
  if (availabilitySlug) {
    const plan = preparePublicProductAvailability(tenantScope, availabilitySlug, getQuery(event))
    const [hostRows, ...rows] = await executeBatch(db, [host, ...plan.queries], { operation: 'Read public availability' })
    const tenant = hostRows?.results[0] as TenantRow | undefined
    if (tenant && isPublicWebsite(tenant)) {
      event.context.publicAvailability = { slug: availabilitySlug, plan, rows } satisfies PublicAvailabilityRead
    }
    return tenant ?? null
  }

  const quoteSlug = /^\/api\/public\/products\/([a-zA-Z0-9_-]+)\/quote$/.exec(path)?.[1]
  if (quoteSlug) {
    const plan = preparePublicTimedQuote(tenantScope, { ...getQuery(event), slug: quoteSlug })
    const [hostRows, ...rows] = await executeBatch(db, [host, ...plan.queries], { operation: 'Read booking quote terms' })
    const tenant = hostRows?.results[0] as TenantRow | undefined
    if (tenant && isPublicWebsite(tenant)) {
      event.context.timedQuote = { slug: quoteSlug, plan, rows } satisfies PublicTimedQuoteRead
    }
    return tenant ?? null
  }

  const routing = splitLocalePrefix(path)
  const requestedLocale = routing.localeSegment && platformLocale(routing.localeSegment)?.locale
  const sourcePath = (requestedLocale ? routing.sourcePath : path).replace(/\/$/, '') || '/'
  const collectionKind = publicDocumentCollectionKind(sourcePath)
  const includeReviews = sourcePath === '/reviews'
  const privateCheckout = /^\/(?:pay\/[^/]+|bookings\/(?:confirmed|stay))$/.test(sourcePath)
  const authoredApi = path === '/api/public/pages'
  const apiPath = authoredApi ? event.url.searchParams.get('path') : null
  const authoredPath = authoredApi ? apiPath?.startsWith('/') && !apiPath.startsWith('//') ? normalizeTenantPagePath(apiPath) : null
    : path.startsWith('/api/') ? null : normalizeTenantPagePath(sourcePath)
  if (!collectionKind && !includeReviews && !privateCheckout && !authoredPath) {
    return queryFirst<TenantRow>(db, host.query, host.params)
  }

  // Check public existence beside the tenant. Hits read the representation and its
  // content together in the ordinary document batch, including publication predicates.
  const document = servedHere && !path.startsWith('/api/')
    ? { query: `${read.query}, ${canonicalDomain} AS canonical_domain, ${servedHere.sql} AS served_here ${selection} LIMIT 1`, params: [...read.params, ...servedHere.params, ...parameters] }
    : { query: `${read.query}, ${canonicalDomain} AS canonical_domain, 1 AS served_here ${selection} LIMIT 1`, params: [...read.params, ...parameters] }
  const documentLocale = authoredApi ? event.url.searchParams.get('locale') : requestedLocale
  const presenceLocale = documentLocale || { sql: '(SELECT locale FROM organization_locales WHERE organization_id = (SELECT id FROM viewer) AND is_source = 1)' }
  const representation = authoredPath ? pageRepresentationQuery({ path: authoredPath, locale: presenceLocale, preview: false }, { sql: '(SELECT id FROM viewer)' }) : null
  const presenceQuery = representation ? [withViewer(authorized, { query: `SELECT 1 FROM (${representation.query})`, params: representation.params })] : []
  const [hostRows, presence] = await executeBatch(db, [document, ...presenceQuery], {
    operation: 'Read public tenant and page existence',
  })
  const tenant = hostRows!.results[0] as (TenantRow & { served_here: number }) | undefined
  if (!tenant || !isPublicWebsite(tenant) || !tenant.served_here) return tenant ?? null
  const source = JSON.parse(tenant.source_locale_rows) as { locale: string }[]
  if (source.length !== 1) return tenant
  await publicCacheRevision(event, db, tenant.id, tenant.public_cache_revision)
  const html = await readCachedHtml(event, tenant.id, tenant.subdomain)
  if (html) {
    event.context.publicHtmlCacheHit = html
    return tenant
  }

  const viewer = { query: 'SELECT ? AS id', params: [tenant.id] }
  const organization = { sql: '(SELECT id FROM viewer)' }
  const locale = { sql: `(SELECT locale FROM organization_locales WHERE organization_id = ${organization.sql} AND is_source = 1)` }
  const authored = authoredPath ? preparePublicAuthoredPage(organization, authoredPath, documentLocale || locale) : null
  const hasPage = Boolean(presence?.results.length)
  const locationRoute = /^\/locations\/([a-z0-9_-]+)(?:\/(menu|reviews))?$/.exec(sourcePath)
  const locationRequest = locationRoute && hasPublicLocationPages(tenant.vertical) ? {
    slug: locationRoute[1]!, page: locationRoute[2] ?? 'location', locale: requestedLocale || source[0]!.locale,
  } : null
  const supportingDocument = collectionKind || includeReviews || locationRequest || privateCheckout
  const plan = authoredApi || (!hasPage && !supportingDocument) ? null : preparePublicShellRows(organization, requestedLocale || locale, { collectionKind, includeReviews, previewMenu: false })
  const localizations = documentLocale && (hasPage || supportingDocument) ? [publicLocalizationsQuery(organization, documentLocale)] : []
  const location = locationRequest ? preparePublicLocationDocument(organization, locationRequest, source[0]!.locale) : null
  const inquiry = hasPage && !authoredApi && authoredPath === '/contact' ? preparePublicInquiryForm(organization, documentLocale || locale) : null
  const returningId = /^\/pay\/([a-f0-9-]+)$/.exec(sourcePath)?.[1]
  const returnPlan = returningId && typeof claim === 'string' && /^[a-f0-9-]{72}$/u.test(claim)
    ? await preparePaymentReturn(tenantScope, returningId, claim) : null
  const queries = [
    ...[...plan?.queries ?? [], ...localizations, ...location?.queries ?? [], ...(hasPage ? authored?.queries ?? [] : []), ...inquiry ? [inquiry.statement] : []]
      .map(query => withViewer(viewer, query)),
    ...(returnPlan ? [returnPlan] : []),
  ]
  const results = queries.length ? await executeBatch(db, queries, { operation: 'Read the public tenant document' }) : []
  const shellLength = plan?.queries.length ?? 0
  const locationStart = shellLength + localizations.length
  const authoredStart = locationStart + (location?.queries.length ?? 0)
  if (plan) {
    const shellResults = results.slice(0, shellLength)
    event.context.publicDocumentShell = {
      organizationId: tenant.id, locale: requestedLocale || source[0]!.locale, collectionKind, includeReviews, plan,
      results: shellResults,
    } satisfies PublicDocumentShell
    if (location && locationRequest) {
      const locations = shellResults[plan.indexes.locations]!.results as NonNullable<PublicLocationDocument['location']>[]
      event.context.publicLocationDocument = {
        ...locationRequest, organization_id: tenant.id, plan: location,
        location: locations.find(row => row.slug === locationRequest.slug),
        results: results.slice(locationStart, authoredStart),
      } satisfies PublicLocationDocument
    }
  }
  if (localizations.length) event.context.publicDocumentLocalizations = {
    organizationId: tenant.id, locale: documentLocale,
    rows: results[shellLength]!.results as StoredPublicLocalizationRow[],
  }
  if (authored) event.context.publicAuthoredPage = {
    organizationId: tenant.id, locale: documentLocale || source[0]!.locale, path: authoredPath!, exists: hasPage, plan: authored,
    rows: hasPage ? results.slice(authoredStart, authoredStart + authored.queries.length) : [],
  }
  if (inquiry) event.context.publicInquiryForm = {
    organizationId: tenant.id, locale: documentLocale || source[0]!.locale,
    value: results[authoredStart + (authored?.queries.length ?? 0)]!.results[0],
  }
  if (returnPlan && typeof claim === 'string') {
    const resolvedLocale = requestedLocale || source[0]!.locale
    event.context.paymentReturnDocument = await sealPaymentReturnDocument(cloudflareEnv(event).BETTER_AUTH_SECRET,
      event.url.host, claim, results.at(-1)?.results[0], { locale: resolvedLocale, source: resolvedLocale === source[0]!.locale })
  }
  return tenant
}

// Blawby's own tenant is the one active organization running the platform
// site. Platform hosts differ per environment (localhost, staging, the
// apex), so the host itself is not the key; the site is.
function platformTenantQuery() {
  return { query: `
      ${TENANT_SELECT_SQL},
             canonical.domain AS canonical_domain
      FROM organization o
      LEFT JOIN organization_domains canonical
        ON canonical.organization_id = o.id AND canonical.role = 'canonical' AND canonical.status = 'active'
      WHERE o.theme_id IN (${PLATFORM_THEME_IDS.map(() => '?').join(', ')})
        AND ${publicTenantVisibilitySql('o', false)}
      LIMIT 1
    `, params: [...PLATFORM_THEME_IDS] }
}

async function resolvePlatformTenant(event: H3Event, db: DbClient): Promise<TenantRow | null> {
  return readTenantFromHost(event, db, 'canonical.domain', `
    FROM organization o
    LEFT JOIN organization_domains canonical
      ON canonical.organization_id = o.id AND canonical.role = 'canonical' AND canonical.status = 'active'
    WHERE o.theme_id IN (${PLATFORM_THEME_IDS.map(() => '?').join(', ')})
      AND ${publicTenantVisibilitySql('o', false)}
  `, [...PLATFORM_THEME_IDS])
}

type DashboardPanes = ReturnType<typeof prepareDashboardPanes>

async function resolveDashboardTenant(event: H3Event, slug: string, panel: string) {
  const env = cloudflareEnv(event)
  const db = env.DB
  if (!db) return null
  const { prepareDashboardPanes } = await import('~/server/utils/dashboard-first-paint')
  // The panes are planned with the rest of the page's batch, once there is a session to read it for.
  const panes = (user: string | BatchQuery) => prepareDashboardPanes(event, slug, `/dashboard/${slug}${panel}${event.url.search}`, user)
  // Better Auth plans the batch inside its own session read once its cookie cache has lapsed, and answers an error thrown there with its own
  // 500. A request the batch cannot be planned for (an unsupported language, an invalid filter, a malformed path) is that reader's error once
  // they are signed in; signed out, they are sent to sign in first.
  let refused: { error: unknown } | undefined
  let plan: ReturnType<typeof prepareDashboardTenant> | undefined
  const read: DashboardAuthRead = {
    queries(token) {
      try {
        plan = prepareDashboardTenant(event, db, env, membershipBySlugQuery(slug, dashboardSessionUserQuery(token)), slug, panes(dashboardSessionUserQuery(token)))
        return plan.queries
      } catch (error) {
        refused = { error }
        return []
      }
    },
  }
  const session = await getDashboardSession(event, env, read)
  if (!session?.user.id) return null
  if (refused) throw refused.error
  plan ??= prepareDashboardTenant(event, db, env, membershipBySlugQuery(slug, session.user.id), slug, panes(session.user.id))
  const results = read.results ?? await executeBatch(db, plan.queries, { operation: 'Read the dashboard document' })
  return plan.present(results, session)
}

/**
 * An account page's one batch: the host, the reader's session read from its row (account screens show what the session holds now), the shell
 * and the account panes the URL draws.
 */
async function resolveAccountTenant(event: H3Event) {
  const env = cloudflareEnv(event)
  const db = env.DB
  if (!db) return null
  const { prepareAccountPage } = await import('~/server/utils/dashboard-first-paint')
  // The page is planned only for a reader with a session: someone signed out is sent to sign in whatever the URL or their language says.
  let prepared: ReturnType<typeof prepareAccountPage> | undefined
  const page = (user: string | BatchQuery) => (prepared ??= prepareAccountPage(event, event.url.pathname + event.url.search))(user)
  const host = platformTenantQuery()
  // As a workspace page's batch: a URL a pane cannot be planned for is that reader's error once they are signed in, not Better Auth's 500.
  let refused: { error: unknown } | undefined
  let plan: ReturnType<typeof page> | undefined
  const read: DashboardAuthRead = {
    queries(token) {
      try {
        plan = page(dashboardSessionUserQuery(token))
        return [host, ...plan.queries]
      } catch (error) {
        refused = { error }
        return []
      }
    },
  }
  const session = await getDashboardSession(event, env, read, true)
  if (!session?.user.id) return null
  if (refused) throw refused.error
  plan ??= page(session.user.id)
  const [tenantResult, ...rows] = read.results ?? await executeBatch(db, [host, ...plan.queries], { operation: 'Read the account page' })
  plan.keep(session, rows)
  setResponseHeader(event, 'cache-control', 'private, no-store')
  return (tenantResult!.results[0] as TenantRow | undefined) ?? null
}

/** The page's one batch: the host, the viewer's membership and workspace, Today or the catalog, and the statements of the panes the URL opens. */
function prepareDashboardTenant(event: H3Event, db: D1Database, env: ReturnType<typeof cloudflareEnv>, membership: BatchQuery, slug: string,
  panes: DashboardPanes) {
  const user = { sql: BATCH_VIEWER.user }
  const host = platformTenantQuery()
  const workspace = prepareDashboardWorkspaceAccess({ sql: BATCH_VIEWER.organization }, user, false, applicationLocale(event), requestNow(event))
  const todayPresentation = { env, event, notificationOffers: false, query: panes.today }
  const today = panes.today ? prepareToday({
    slug, membership, now: requestNow(event), locale: applicationLocale(event), range: todayRange(panes.today),
    staffAccessWrites: staffAccessWritesEnabled(env), presentation: todayPresentation, document: true,
  }) : null
  const catalogQuery = panes.menu ?? panes.list
  const catalog = catalogQuery ? prepareDashboardCatalog(catalogQuery, applicationLocale(event)) : null
  const statements = [
    host, membership,
    ...workspace.queries.map(query => withViewer(membership, query)),
    ...(today?.queries.slice(1) ?? []),
    ...(catalog?.queries.map(query => withViewer(membership, query)) ?? []),
    ...panes.statements.map(query => withViewer(membership, query)),
    ...panes.accountStatements,
  ]
  // A read two parts of the page make (the workspace's calendar and a calendar pane's, its features and the inbox's) is sent once.
  const queries: BatchQuery[] = []
  const sent = new Map<string, number>()
  const slots = statements.map(statement => {
    const key = `${statement.query}\0${JSON.stringify(statement.params ?? [])}`
    let slot = sent.get(key)
    if (slot === undefined) sent.set(key, slot = queries.push(statement) - 1)
    return slot
  })
  return { queries, present: (results: D1Result[], session: NonNullable<Awaited<ReturnType<typeof getDashboardSession>>>) => present(slots.map(slot => results[slot]!), session) }

  async function present([tenantResult, viewerResult, ...rest]: D1Result[], session: NonNullable<Awaited<ReturnType<typeof getDashboardSession>>>) {
    const tenant = tenantResult!.results[0] as TenantRow | undefined
    if (!tenant) return null
    await readPublicSourceLocale(event, db, tenant.id, JSON.parse(tenant.source_locale_rows) as unknown[])
    const viewer = await readDashboardMembership(event, slug, async () => viewerResult!.results[0])
    // The Expo handler serves the unavailable-business state from this batch’s missing membership.
    if (!viewer) return tenant
    const organization = dashboardOrganizationFrom(viewer)
    const userId = session.user.id
    if (organization.userId !== userId) throw new Error('Dashboard membership does not match the Better Auth session')
    event.context.dashboardWorkspaceSlug = organization.slug
    await readDashboardWorkspaceAccess(event, { db, env, organization }, false, workspace.read(rest.slice(0, workspace.queries.length), organization.id))
    const panelRows = rest.slice(workspace.queries.length)
    if (today) {
      todayPresentation.notificationOffers = !session.session.impersonatedBy
      await readDashboardTodayDocument(event, slug, {
        session_id: session.session.id,
        read: () => today.read([viewerResult!, ...panelRows.slice(0, today.queries.length - 1)]),
      })
    }
    if (catalog) prepareCatalogDocumentContext(event, slug, catalog.read(panelRows.slice(0, catalog.queries.length), organization.id))
    const paneRows = panelRows.slice((today ? today.queries.length - 1 : 0) + (catalog?.queries.length ?? 0))
    panes.keep({ env, db, session, organization, userId }, paneRows.slice(0, panes.statements.length), paneRows.slice(panes.statements.length))
    setResponseHeader(event, 'cache-control', 'private, no-store')
    await setDashboardSocketScope(event, env, { slug, organizationId: organization.id, sessionId: session.session.id, userId })
    return tenant
  }
}

function publicTenantMedia(tenant: Pick<TenantRow, 'media_json'>) {
  return organizationSocialMediaFromJson(tenant.media_json)
}

/** The site's logo and its optional dark-ground logo, each as its placement presents it. */
function siteLogos(mediaJson: string): SiteLogo[] {
  const placements = JSON.parse(mediaJson) as Array<{ slot: string; public_url: string | null; presentation: unknown }>
  return placements
    .filter(item => (LOGO_SLOTS as readonly string[]).includes(item.slot) && item.public_url)
    .map(item => ({
      slot: item.slot as SiteLogo['slot'],
      url: item.public_url!,
      presentation: item.presentation == null ? ORIGINAL_LOGO_PRESENTATION : parseLogoPresentation(item.presentation),
    }))
}

/** The profiles a site links to are the accounts connected in Integrations, and only those. */
function connectedSocialProfiles(tenant: Pick<TenantRow, 'facebook_page_id' | 'instagram_username'>) {
  return [
    ...(tenant.facebook_page_id ? [{ network: 'facebook' as const, url: `https://www.facebook.com/${encodeURIComponent(tenant.facebook_page_id)}` }] : []),
    ...(tenant.instagram_username ? [{ network: 'instagram' as const, url: `https://www.instagram.com/${encodeURIComponent(tenant.instagram_username)}/` }] : []),
  ]
}

export interface SpentSubdomainResolution {
  spent: true
  successorDomain: string | null
}

function isSpentSubdomainResolution(
  value: TenantRow | SpentSubdomainResolution,
): value is SpentSubdomainResolution {
  return 'spent' in value
}

/** What a guest's browser needs to open this business's Stripe form; null until the account can take payments in a configured mode. */
function publicPaymentAccount(env: CloudflareEnv, row: string | null): PaymentAccount | null {
  if (!row) return null
  const account = JSON.parse(row) as { stripe_account_id: string; livemode: number }
  const publishable_key = paymentsStripeKeys(env, account.livemode === 1)?.publishableKey
  return publishable_key ? { stripe_account_id: account.stripe_account_id, publishable_key } : null
}

function requireTenantMetadata(tenant: Pick<TenantRow, 'theme_id' | 'vertical' | 'name'>, source: string) {
  const themeId = tenant.theme_id?.trim()
  const vertical = tenant.vertical?.trim()
  const name = tenant.name?.trim()
  if (!themeId || !vertical || !name) {
    throw new HTTPError({
      statusCode: 500,
      statusMessage: `Tenant ${source} is missing canonical identity or site metadata`,
      data: { code: 'TENANT_METADATA_INCOMPLETE' },
    })
  }
  return { themeId, vertical, name }
}

async function resolveRegisteredSubdomainTenant(
  event: H3Event,
  db: DbClient,
  tenantSlug: string,
): Promise<TenantRow | null> {
  return readTenantFromHost(event, db, 'canonical.domain', `
      FROM organization o
      JOIN organization_domains requested
        ON requested.organization_id = o.id
       AND requested.type = 'subdomain'
       AND requested.status = 'active'
      LEFT JOIN organization_domains canonical
        ON canonical.organization_id = o.id
       AND canonical.role = 'canonical'
       AND canonical.status = 'active'
      WHERE o.subdomain = ?
    `, [tenantSlug])
}

/**
 * The one place `organization.status` decides anything. A tenant is served
 * publicly only when it is Live and provisioning has finished; a Draft tenant,
 * or one still provisioning, is served to a holder of a valid preview token for
 * it — which is what "preview" means everywhere in this product: the real site,
 * on its real host, rendered by the real templates, with unpublished content
 * and no caching.
 *
 * `suspended` is Blawby's own hold and is nobody's to look past, the owner's
 * preview token included.
 *
 * Returns false when the request may not see this tenant at all.
 */
async function authorizeTenant(event: H3Event, tenant: TenantRow): Promise<boolean> {
  if (tenant.status === 'suspended') {
    event.context.previewAuthorized = false
    return false
  }
  const previewSecret = previewSecretOf(cloudflareEnv(event))
  const authorized = await resolvePreviewAuthorization(event, tenant.id, previewSecret)
  event.context.previewAuthorized = authorized
  // A live site is public either way; the flag still travels, because preview
  // also means "show me the drafts" — an unpublished article on a site that is
  // already live is previewed the same way.
  return isPublicWebsite(tenant) || authorized
}

function setResolvedTenantContext(
  event: H3Event,
  tenant: TenantRow,
  host: string,
  canonicalDomain: string | null,
) {
  const metadata = requireTenantMetadata(tenant, tenant.id)
  const socialMedia = publicTenantMedia(tenant)
  const resolvedSite = resolvePublicSite({ themeId: metadata.themeId})
  const siteSurface = resolvedSite.slug
  const isPlatform = siteSurface === 'platform'
  const logos = siteLogos(tenant.media_json)
  const fontPreset = resolveOrganizationFontPreset(tenant.font_preset_type === null ? undefined : tenant.font_preset)
  const palette = !isPlatform
    ? resolveSitePalette(tenant.palette === null ? undefined : parseSitePalette(JSON.parse(tenant.palette)))
    : null
  const recipe = parseSiteRecipe(tenant)

  event.context.organizationId = tenant.id
  event.context.themeId = metadata.themeId
  event.context.tenantType = isPlatform ? TENANT_TYPES.PLATFORM : TENANT_TYPES.TENANT
  event.context.tenantHost = hostnameOf(host)
  event.context.canonicalDomain = canonicalDomain
  event.context.organization = {
    id: tenant.id,
    subdomain: tenant.subdomain,
    name: metadata.name,
    brand_description: tenant.brand_description,
    theme_id: metadata.themeId,
    vertical: metadata.vertical,
    // The business's own clock: a visit is counted on its local day.
    timezone: tenant.timezone,
    copyright_year: localPartsAt(new Date(), tenant.timezone).year,
    payments: publicPaymentAccount(cloudflareEnv(event), tenant.payment_account),
    source_locale: sourceLocaleFromRows(tenant.id, JSON.parse(tenant.source_locale_rows) as unknown[]).locale,
    published_locales: JSON.parse(tenant.published_locales) as string[],
    platform_privacy_locales: JSON.parse(tenant.platform_privacy_locales) as string[],
    site: resolvedSite,
    fontPreset,
    palette,
    recipe,
    logos,
    social_profiles: connectedSocialProfiles(tenant),
    policies: [
      ...(tenant.privacy_policy ? ['privacy' as const] : []),
      ...(tenant.terms_policy ? ['terms' as const] : []),
      ...(tenant.acceptable_use_policy ? ['acceptable-use' as const] : []),
    ],
    ...socialMedia,
  }
}

// The request middleware (server/middleware/tenant-resolution.ts) answers every path that needs no tenant and loads this
// module for the rest, so the page reads it imports are not part of the Worker's startup.
export async function resolveRequestTenant(event: H3Event, tenantPath: string) {
  const url = event.url;
  const host = (event.req.headers.get("host")) || "";
  const env = cloudflareEnv(event);
  const dashboard = tenantPath === '/dashboard' || tenantPath.startsWith('/dashboard/')

  // The local harness and the staging alias name the tenant explicitly.
  // An unresolvable selector must never become the platform's homepage.
  const previewSlug = usesTenantHeader(host) ? event.req.headers.get("x-preview-tenant") : null
  const aliasSlug = environmentTenantAliasSlug(host, env)
  const requestedSlug = previewSlug ?? aliasSlug
  const isPlatformRequest = requestedSlug === null && isPlatformHost(host, env)
  // Sign-in needs no platform site. Tenant addresses still resolve their successor or return Gone.
  if (isPlatformRequest && tenantPath === '/api/post-login') return
  const workspaceSlug = isPlatformRequest && event.method === 'GET'
    ? /^\/dashboard\/([^/]+)(?:\/|$)/.exec(tenantPath)?.[1] : undefined
  const workspaceDocument = workspaceSlug && !DASHBOARD_SEGMENTS.includes(workspaceSlug)
  const workspaceTenant = workspaceDocument
    ? await resolveDashboardTenant(event, workspaceSlug, tenantPath.slice(`/dashboard/${workspaceSlug}`.length)) : undefined
  const accountDocument = isPlatformRequest && event.method === 'GET' && dashboard && !workspaceDocument
  const accountTenant = accountDocument ? await resolveAccountTenant(event) : undefined
  if (event.method === 'GET' && dashboard && !(await getDashboardSession(event, env))?.user.id) {
    return redirect(buildLoginUrl({ redirect: `${url.pathname}${url.search}` }), 302)
  }

  const tenant = workspaceDocument ? workspaceTenant : accountDocument ? accountTenant
    : requestedSlug !== null
      ? env.db && /^[a-z0-9-]+$/.test(requestedSlug) ? await resolveRegisteredSubdomainTenant(event, env.db, requestedSlug) : null
      : isPlatformRequest ? env.db ? await resolvePlatformTenant(event, env.db) : null : await resolveTenant(host, event)

  // The return route carries the live host predicate into its settlement batch.
  if (event.context.authorizedPaymentReturn) return

  if (tenant && isSpentSubdomainResolution(tenant)) {
    if (tenant.successorDomain) {
      const status = event.method === 'GET' || event.method === 'HEAD' ? 301 : 308
      return redirect(`https://${tenant.successorDomain}${url.pathname}${url.search}`, status)
    }
    throw new HTTPError({ statusCode: 410, statusMessage: 'Gone' })
  }

  if (tenant && !isPlatformRequest && event.method === 'GET' && tenantPath === '/' && url.search === PUBLIC_WEBSITE_QUERY) {
    clearPreviewAuthorization(event)
    setResponseHeader(event, 'cache-control', 'private, no-store')
    return redirect('/', 303)
  }

  if (tenant && await authorizeTenant(event, tenant)) {
    try {
      await publicCacheRevision(event, env.db!, tenant.id, tenant.public_cache_revision)
      setResolvedTenantContext(event, tenant, host, requestedSlug !== null ? hostnameOf(host) : tenant.canonical_domain)
      const { id, default_currency, contact_email, contact_phone, vertical, brand_description, seo_title,
        seo_description, search_console_verification, has_compliance, name } = tenant
      await seedPublicBase(event, {
        id, default_currency, contact_email, contact_phone, vertical, brand_description, seo_title, seo_description,
        search_console_verification, has_compliance, theme_id: tenant.theme_id!, name,
      }, event.context.previewAuthorized === true)
      event.context.tenantSourceLocaleRows = { organizationId: tenant.id, rows: JSON.parse(tenant.source_locale_rows) as unknown[],
        published: JSON.parse(tenant.published_locales) as string[] }
      event.context.tenantConfigRow = tenant
    } catch (error) {
      if (HTTPError.isError(error)) throw error
      throw new HTTPError({
        statusCode: 500,
        statusMessage: 'Tenant metadata is invalid',
        cause: error,
        data: { code: 'TENANT_METADATA_INVALID', reason: error instanceof Error ? error.message : String(error) },
      })
    }
    return
  }

  if (isPlatformRequest) {
    throw new HTTPError({ statusCode: 500, statusMessage: 'No active organization runs the platform site', data: { code: 'PLATFORM_TENANT_MISSING' } })
  }
  throw new HTTPError({ statusCode: 404, statusMessage: 'Organization Not Found' })
}

export async function resolveTenant(
  host: string,
  event: H3Event,
): Promise<TenantRow | SpentSubdomainResolution | null> {
  const runtimeEnv = cloudflareEnv(event);
  const db = runtimeEnv.db;
  const hostname = hostnameOf(host);

  if (!db || !hostname) return null;
  // tenant-routing redirects a page on any host but the canonical one, unless the canonical one is a free subdomain.
  const freeDomainSuffix = `.${platformHostname(runtimeEnv)}`

  // Local development support (e.g., demo.localhost)
  if (hostname.includes(".localhost")) {
    const subdomain = hostname.split(".")[0];
    if (!subdomain) return null
    return await readTenantFromHost(event, db, "o.subdomain || '.localhost'", `
      FROM organization o
      WHERE o.subdomain = ?
    `, [subdomain]);
  }

  const tenant = await readTenantFromHost(event, db, 'COALESCE(canonical.domain, sd.domain)', `
    FROM organization o
    JOIN organization_domains sd ON o.id = sd.organization_id
    LEFT JOIN organization_domains canonical
      ON canonical.organization_id = o.id AND canonical.role = 'canonical' AND canonical.status = 'active'
    WHERE sd.domain = ? AND sd.type IN ('custom', 'subdomain') AND sd.status = 'active'
  `, [hostname], { sql: '(canonical.domain IS NULL OR canonical.domain = sd.domain OR substr(canonical.domain, -?) = ?)',
    params: [freeDomainSuffix.length, freeDomainSuffix] })
  if (tenant || event.context.authorizedPaymentReturn) return tenant

  const spent = await queryFirst<{ successor_domain: string | null }>(
    db,
    "SELECT successor_domain FROM organization_domains WHERE domain = ? AND status = 'retired' LIMIT 1",
    [hostname],
  )
  return spent
    ? { spent: true, successorDomain: spent.successor_domain }
    : null
}
