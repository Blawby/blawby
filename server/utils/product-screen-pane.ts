import type { H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { agreementScreenPane } from '~/server/utils/agreement-screen'
import { bookingScreenPane } from '~/server/utils/booking-screen'
import { offeringScreenPane } from '~/server/utils/offering-screen'
import { optionsScreenPane } from '~/server/utils/options-screen'
import { stayHomeScreenPane } from '~/server/utils/stay-home-screen'
import { stayPublicationPane } from '~/server/utils/stay-publication-screen'
import { teamScreenPane } from '~/server/utils/team-screen'
import { turnoverScreenPane } from '~/server/utils/turnover-screen'
import { photoScreenPane } from '~/server/utils/photo-screen'
import { stayIndexScreenPane } from '~/server/utils/stay-index-screen'
import { productLeafPane } from '~/server/utils/listing-screen'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * A screen under a product's editor as a pane: its statements, chosen from the screen's name alone, and its document from their rows. The
 * dashboard page's batch carries them, and the screen's own address reads them in one batch with the membership.
 */
export function productScreenPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null = null): MemberPane<CatalogScreenDocument> | undefined {
  const pane = bookingScreenPane(event, slug, productId, screen) ?? teamScreenPane(event, slug, productId, screen) ?? agreementScreenPane(event, slug, productId, screen)
    ?? optionsScreenPane(event, slug, productId, screen) ?? turnoverScreenPane(event, slug, productId, screen) ?? stayPublicationPane(event, slug, productId, screen)
    ?? stayHomeScreenPane(event, slug, productId, screen) ?? offeringScreenPane(event, slug, productId, screen) ?? photoScreenPane(event, slug, productId, screen)
    ?? stayIndexScreenPane(event, slug, productId, screen, locationId) ?? productLeafPane(event, slug, productId, screen)
  return pane ? { ...pane, read: async (resources, at) => ({ ...await pane.read(resources, at), airbnb_notice: airbnbNotice(applicationLocale(event)) }) } : undefined
}

/** What a listing screen says when Airbnb didn't take a change the host saved. */
export function airbnbNotice(locale: string): NonNullable<CatalogScreenDocument['airbnb_notice']> {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { title: t('airbnb_didn_t_get_this_change'), locked: t('airbnb_has_this_locked_unlock_it_in_the_listing_s_preferences_then_make_the_same_change'),
    unlocked: t('airbnb_doesn_t_let_blawby_change_this_make_the_same_change_on_airbnb'), open_label: t('open_on_airbnb'), done_label: t('done') }
}
