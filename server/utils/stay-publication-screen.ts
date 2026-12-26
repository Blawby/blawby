import type { ListingStatus } from '~/server/integrations/channex/listing-status'
import { HTTPError, type H3Event } from 'nitro'
import { STAY_CHANNEL_LABELS } from '~/shared/stay-channels'
import type { ProductReadLeaf } from '~/server/utils/dashboard-editor-resources'
import { prepareHomesQuote } from '~/server/utils/billing'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { selectPrice } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { STAY_SETUP_MIN_PHOTOS, stayListingPhotos } from '~/shared/stay-home-setup'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'

function channelLabels(row: ListingStatus['channels'][number], locale: string) {
  return {
    label: row.channel === 'website' ? platformText(locale, 'cms.your_website') : STAY_CHANNEL_LABELS[row.channel],
    status: platformText(locale, row.status === 'in_progress' ? 'cms.listing_in_progress' : `cms.${row.status}`),
  }
}

function mixed(status: ListingStatus) {
  return status.tone !== 'success' && status.channels.some(row => row.status !== 'unlisted')
}

export function listingBadge(status: ListingStatus, locale: string): NonNullable<CatalogRow['badge']> {
  const label = mixed(status) ? status.channels.map(row => {
    const channel = channelLabels(row, locale)
    return `${channel.label}, ${channel.status}`
  }).join('. ') : platformText(locale, `cms.${status.status}`)
  return { label, tone: status.tone, dot_only: true }
}

export function listingHeading(status: ListingStatus, locale: string) {
  return mixed(status)
    ? { label: platformText(locale, 'cms.listing_status'), badge: listingBadge(status, locale) }
    : { label: platformText(locale, `cms.${status.status}`) }
}

/** One row per place the home should be bookable; a red or amber row opens what fixes it, the website's its visibility (Accept bookings sits beside it). */
export function listingChannelRows(status: ListingStatus, slug: string, base: string, locale: string, manage: boolean): NonNullable<CatalogRow['status_rows']> {
  const dashboard = `/dashboard/${encodeURIComponent(slug)}`
  return status.channels.map(row => {
    const channel = row.channel
    const website = channel === 'website'
    // Each channel's own connection screen; Booking.com has none of its own, so it opens the connections list.
    const destination = website ? `${base}/publication/visibility` : `${dashboard}/integrations${channel === 'booking_com' ? '' : `/${channel}`}`
    const labels = channelLabels(row, locale)
    return { id: `channel-${channel}`, label: labels.label,
      badge: { label: labels.status, tone: row.status === 'listed' ? 'success' : row.status === 'in_progress' ? 'warning' : 'error', dot_only: true },
      ...manage && (website || row.status !== 'listed') ? { to: destination } : {} }
  })
}

/** Whether a stay is listed and taking bookings: its publish checklist, visibility choice and bookings switch. */
export function stayPublicationLeaf(event: H3Event, slug: string, productId: string, screen: string): ProductReadLeaf | null {
  if (screen !== 'publication' && !screen.startsWith('publication/')) return null
  const quote = screen === 'publication/visibility' ? prepareHomesQuote({ sql: BATCH_VIEWER.organization }, productId) : null
  return { statements: quote?.queries ?? [], read: async ({ product, locations, public_url, public_urls, host_profile_published }, { organization, rows, env }) => {
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    if (product.kind !== 'stay' || !product.stay) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
    const currency = organization.default_currency
    if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
    const owner = organization.role.split(',').some(role => role === 'owner' || role === 'admin')
    const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    const org = encodeURIComponent(organization.id)
    const published = product.publications.some(row => row.organization_id === organization.id && row.published)
    const status = product.stay.listing_status
    const document = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
    const leaf = (id: string, label: string, summary: string, extra: Partial<CatalogRow> = {}): CatalogRow =>
      ({ id, label, summary, to: `${base}/publication/${id}`, document: document(`publication/${id}`), ...extra })
    const hasPrice = product.variants.some(variant => variant.active && selectPrice(variant.prices, { currency, location_id: product.stay!.location_id }))
    const form = (title: string, fields: CatalogScreenDocument['fields'], path: string, method: 'PUT' | 'PATCH', baseBody: Record<string, unknown>, lead?: string): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...(lead ? { lead } : {}),
      commit: { kind: 'submit_request', path, method, return_to: `${base}/publication`, base: baseBody,
        ...(screen === 'publication/availability' && { completion_failed_label: t('availability_saved_update_failed') }) },
    })

    const photos = stayListingPhotos(product).length
    const hasPhotos = photos >= STAY_SETUP_MIN_PHOTOS
    const publishable = hasPrice && hasPhotos && host_profile_published
    // A draft's publish form opens once its steps are done; until then its address shows the steps.
    if (screen === 'publication' || (screen === 'publication/visibility' && !published && !publishable)) {
      const place = (locations ?? []).find(entry => entry.id === product.stay!.location_id)
      const urls = public_url ? [['item', public_url] as const] : Object.entries(public_urls)
      const link_cards = urls.map(([id, url]) => ({ id, title: place && urls.length > 1 ? t('link_value_1', { value_1: place.title }) : t('link'), url, labelled: true as const, open_label: t('open'), copy_label: t('copy'), copied_label: t('copied'), copy_error: t('copy_failed_select_the_link') }))
      const availability = leaf('availability', t('accept_bookings'), product.active ? t('accepting_new_bookings') : t('bookings_paused'))
      const card = { id: 'listing-status', ...listingHeading(status, locale), status_rows: listingChannelRows(status, slug, base, locale, owner) }
      // An unpublished home lists its steps to publish under its channels, the last opening Publish listing once the others are done.
      if (!published) {
        const host = product.stay.assigned_member_id
        const counted = t(photos === 1 ? 'value_1_photo' : 'value_1_photos', { value_1: photos })
        return { title: t('complete_steps_to_publish'), presentation: dashboardPresentation, fields: [], back_to: base, link_cards, rows: [card,
          leaf('price', t('nightly_price'), hasPrice ? t('nightly_price_set') : t('required_to_publish'), { icon: hasPrice ? 'i-lucide-circle-check' : 'i-lucide-circle', status: hasPrice ? 'success' : 'neutral', to: `${base}/price/nightly`, document: document('price/nightly') }),
          { id: 'photo', label: hasPhotos ? t('photos_5e3147') : t('add_count_photos', { count: STAY_SETUP_MIN_PHOTOS }), summary: hasPhotos ? counted : [t('required_to_publish'), photos ? counted : null].filter(Boolean).join(' · '),
            icon: hasPhotos ? 'i-lucide-circle-check' : 'i-lucide-circle', status: hasPhotos ? 'success' : 'neutral', to: `${base}/photo`, document: document('photo') },
          { id: 'host', label: t('host_profile'), summary: host_profile_published ? t('profile_published') : t('required_to_publish'), icon: host_profile_published ? 'i-lucide-circle-check' : 'i-lucide-circle',
            status: host_profile_published ? 'success' : 'neutral',
            to: host ? `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(host)}/profile` : `${base}/team`, ...(host ? {} : { document: document('team') }) },
          ...(publishable && owner ? [leaf('visibility', t('publish_listing'), t('show_on_your_website'))] : []),
          // A home live through its channels takes bookings without the website, so its bookings switch stays here.
          ...(product.stay.live ? [availability] : []),
        ] }
      }
      return { title: t('listing_status'), presentation: dashboardPresentation, fields: [], back_to: base, link_cards, artwork: '/images/empty-states/homes.webp', row_style: 'cards', rows: [card,
        { ...availability, outlined: true },
      ] }
    }
    if (screen === 'publication/availability') {
      return form(t('accept_bookings'), [{ key: 'active', label: t('accept_bookings'), kind: 'toggle', value: String(product.active) }],
        `/api/editor/organizations/${org}/products/${encodeURIComponent(productId)}`, 'PATCH', {}, t('your_page_can_stay_visible_while_bookings_are_paused'))
    }
    if (screen === 'publication/visibility' && owner && quote) {
      const units = quote.publicationUnits(rows)
      const billing = async (): Promise<string | undefined> => {
        if (!units) return
        const adding = published ? -units : units
        const allowance = quote.stored(rows, organization.id, adding)
        if (!allowance.allowed) return t('basic_includes_value_1_live_value_2_choose_growth_or_business_to', { value_1: allowance.included, value_2: t(allowance.included === 1 ? 'home_4ea140' : 'homes_cd6688') })
        if (allowance.included) return published ? undefined : t('published_this_home_is_included_in_basic')
        const priced = await quote.read(rows, env, organization.id, adding)
        if (!priced.adding.amount_minor) return
        const change = published ? t('unlisting_reduces_your_live_home_charge')
          : t(units === 1 ? 'published_this_home_adds_one_home_to_your_plan_s_per_home_monthly_charge' : 'listing_increases_your_live_home_charge')
        if (published && priced.billing.trial_end) return t('unlisting_reduces_your_live_home_charge_during_trial')
        const date = priced.billing.trial_end ?? priced.billing.period_end
        if (!date) throw new Error(t('a_billed_home_has_no_billing_period'))
        return t(priced.billing.trial_end ? 'value_1_once_your_free_trial_ends_on_value_2_it_is' : 'value_1_billed_on_your_next_invoice_on_value_2', {
          value_1: change, value_2: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: organization.timezone }).format(new Date(date)),
        })
      }
      const disclosure = await billing()
      const planLink = disclosure ? { link: { label: t('plan_and_billing'), to: `/dashboard/${encodeURIComponent(slug)}/billing` } } : {}
      const reservations = t('unlisting_keeps_existing_reservations')
      const title = t(published ? 'website_visibility' : 'publish_listing')
      return { ...form(title, [{
        key: 'published', label: title, kind: 'radio', value: published ? 'listed' : 'unlisted',
        choices: [
          { value: 'listed', label: t('published'), icon: 'i-lucide-circle-check', description: t('your_listing_is_visible_on_your_website'), body: { published: true } },
          { value: 'unlisted', label: t('not_published'), icon: 'i-lucide-circle', description: t('your_listing_is_hidden_from_your_website'), body: { published: false } },
        ],
        per_choice: { field: 'published', values: {
          ...(!published && disclosure ? { listed: { note: disclosure, ...planLink } } : {}),
          unlisted: published && disclosure ? { note: `${reservations} ${disclosure}`, ...planLink } : { note: reservations },
        } },
      }], `/api/editor/organizations/${org}/products/${encodeURIComponent(productId)}/publication`, 'PUT', {}), allow_unchanged: false }
    }
    throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  } }
}
