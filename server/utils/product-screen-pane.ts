import { HTTPError, type H3Event } from 'nitro'
import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { agreementScreenPane } from '~/server/utils/agreement-screen'
import { bookingScreenPane } from '~/server/utils/booking-screen'
import { offeringScreenPane } from '~/server/utils/offering-screen'
import { optionsScreenPane } from '~/server/utils/options-screen'
import { stayHomeScreenPane } from '~/server/utils/stay-home-screen'
import { stayPublicationLeaf } from '~/server/utils/stay-publication-screen'
import { teamScreenPane } from '~/server/utils/team-screen'
import { turnoverScreenPane } from '~/server/utils/turnover-screen'
import { photoLeaf } from '~/server/utils/photo-screen'
import { stayIndexScreenPane } from '~/server/utils/stay-index-screen'
import { productLeafScreen } from '~/server/utils/listing-screen'
import { platformText } from '~/shared/platform-locales'
import { productFieldScreen } from '~/shared/dashboard-route'
import { prepareDashboardProductRead, type DashboardProductRead, type ProductReadLeaf } from '~/server/utils/dashboard-editor-resources'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { AIRBNB_LISTING_ONLY_FIELD_KEYS } from '~/shared/catalog-routes'

/**
 * A screen under a product's editor as a pane: its statements, chosen from the screen's name alone, and its document from their rows. The
 * dashboard page's batch carries them, and the screen's own address reads them in one batch with the membership.
 */
export function productScreenPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null = null, from?: string): MemberPane<CatalogScreenDocument> | undefined {
  const listing = bookingScreenPane(event, slug, productId, screen, locationId) ?? teamScreenPane(event, slug, productId, screen) ?? agreementScreenPane(event, slug, productId, screen)
    ?? optionsScreenPane(event, slug, productId, screen) ?? turnoverScreenPane(event, slug, productId, screen) ?? stayHomeScreenPane(event, slug, productId, screen)
    ?? offeringScreenPane(event, slug, productId, screen) ?? stayIndexScreenPane(event, slug, productId, screen, locationId)
  const leaf = listing ? null : productLeaf(event, slug, productId, screen, from)
  const pane = leaf || productFieldScreen(screen) ? productReadPane(event, slug, productId, screen, locationId, leaf) : listing
  // The editor opens a leaf beside it on a wide screen, which its rows choose: that leaf is drawn from the editor's own product read.
  const opens = screen === 'index' || screen === 'arrival' ? { opens: () => openedLeafPane(event, slug, productId) } : {}
  if (!pane) return undefined
  const own = pane.statements.length
  return { ...pane, ...opens, statements: [...pane.statements, connectedAssistants(productId)], read: async (resources, at) => ({
    ...await pane.read({ ...resources, rows: resources.rows.slice(0, own) }, at), airbnb_notice: airbnbNotice(applicationLocale(event), productId, resources.organization.id, resources.rows[own]!.results) }) }
}

/** A leaf drawn from the product's editor read: a home's publication and listing leaves, and any listing's photos. */
const productLeaf = (event: H3Event, slug: string, productId: string, screen: string, from?: string) =>
  stayPublicationLeaf(event, slug, productId, screen) ?? photoLeaf(event, slug, productId, screen, from) ?? productLeafScreen(event, slug, productId, screen)

/**
 * A product's screen read on its own: the pane the page's batch carries, its statements read with the membership in one batch. The business is
 * named by its slug, or by its id as released iOS builds address the editor. A pane's statements are chosen from the screen alone, so for an id
 * the slug read in that batch names the document's links.
 */
export async function readProductScreen(event: H3Event, business: { slug: string } | { id: string }, productId: string, screen: string, locationId: string | null = null, from?: string): Promise<CatalogScreenDocument> {
  const planned = productScreenPane(event, 'slug' in business ? business.slug : business.id, productId, screen, locationId, from)
  if (!planned) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  const resources = await readDashboardMemberResources(event, 'slug' in business ? business : business.id, planned.statements)
  if ('slug' in business) return planned.read(resources)
  const pane = productScreenPane(event, resources.organization.slug, productId, screen, locationId, from)!
  if (JSON.stringify(pane.statements) !== JSON.stringify(planned.statements)) throw new Error(`The ${screen} screen's statements depend on the business's slug`)
  return pane.read(resources)
}

/**
 * A screen drawn from the product's one editor read: a field at `locationId`'s scope is the offering's own field document, or for a home that has
 * none the listing leaf of the same name; any other listing leaf is the product's. The leaf's statements ride in the same batch.
 */
function productReadPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null, leaf: ProductReadLeaf | null): MemberPane<CatalogScreenDocument> {
  const field = productFieldScreen(screen)
  const product = prepareDashboardProductRead(productId, true, undefined, { editCollections: screen === 'collections' })
  const own = product.queries.length
  return { slug, statements: [...product.queries, ...leaf?.statements ?? []], read: async resources => {
    const read = await product.read(resources.rows.slice(0, own), { ...resources, locale: applicationLocale(event) }, field ? locationId : null)
    return productScreenFrom(read, { ...resources, rows: resources.rows.slice(own) }, screen, leaf)
  } }
}

function productScreenFrom(read: DashboardProductRead, resources: MemberResources, screen: string, leaf: ProductReadLeaf | null): CatalogScreenDocument | Promise<CatalogScreenDocument> {
  if (productFieldScreen(screen) && read.field_documents && Object.hasOwn(read.field_documents, screen)) return read.field_documents[screen]!
  if (leaf) return leaf.read(read, resources)
  throw new HTTPError({ statusCode: 404, message: 'This Product editor document is unavailable', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
}

/**
 * The leaf an editor opens beside it, at the path its rows chose: its statements are the editor's own product read, statement for statement, so the
 * page's batch sends that read once. A field or a leaf of that read is drawn from it; a leaf with rows of its own (a price, a team) is read on its own.
 */
function openedLeafPane(event: H3Event, slug: string, productId: string): MemberPane<CatalogScreenDocument> {
  const product = prepareDashboardProductRead(productId)
  return { slug, statements: [...product.queries, connectedAssistants(productId)], read: async (resources, at) => {
    const assistants = resources.rows.at(-1)!.results
    resources = { ...resources, rows: resources.rows.slice(0, -1) }
    const query = new URL(at!, 'https://dashboard.local').searchParams
    const screen = query.get('screen') ?? ''
    const locationId = query.get('location_id')
    const field = productFieldScreen(screen)
    const from = query.get('from') ?? undefined
    const leaf = productLeaf(event, slug, productId, screen, from)
    if (!field && (!leaf || leaf.statements.length)) return readProductScreen(event, { slug }, productId, screen, locationId, from)
    const read = await product.read(resources.rows, { ...resources, locale: applicationLocale(event) }, field ? locationId : null)
    return { ...await productScreenFrom(read, resources, screen, leaf), airbnb_notice: airbnbNotice(applicationLocale(event), productId, resources.organization.id, assistants) }
  } }
}

/**
 * For a home syncing with Airbnb, which AI assistants the reader connected to Blawby: one row, or none for any other product, which then has no
 * notice. Better Auth stores an OAuth client's `redirectUris` as a JSON array of strings (`string[]` on an adapter without arrays, read in the
 * installed `@better-auth/core` adapter factory); consent is the signed-in member's own, and names the client by its public `clientId` (Better Auth's `findConsent`). ChatGPT's connector redirects to chatgpt.com and
 * Claude's to claude.ai, or claude.com as its documentation says it may move to.
 */
export const connectedAssistants = (productId: string | string[]) => ({ query: `SELECT
    EXISTS (SELECT 1 FROM oauthConsent k JOIN oauthClient c ON c.clientId = k.clientId AND c.disabled = 0, json_each(c.redirectUris) u
      WHERE k.userId = (SELECT user_id FROM viewer) AND u.value LIKE 'https://chatgpt.com/%') AS chatgpt,
    EXISTS (SELECT 1 FROM oauthConsent k JOIN oauthClient c ON c.clientId = k.clientId AND c.disabled = 0, json_each(c.redirectUris) u
      WHERE k.userId = (SELECT user_id FROM viewer) AND (u.value LIKE 'https://claude.ai/%' OR u.value LIKE 'https://claude.com/%')) AS claude
  WHERE EXISTS (SELECT 1 FROM product_airbnb_listings l WHERE l.organization_id = (SELECT organization_id FROM viewer) AND l.product_id IN (SELECT value FROM json_each(?)) AND l.enabled = 1)`, params: [JSON.stringify(Array.isArray(productId) ? productId : [productId])] })
/** Each assistant's chat, which takes a first message in `q`, and its browser extension in the Chrome Web Store. */
const ASSISTANTS = [
  { key: 'chatgpt', name: 'ChatGPT', chat: 'https://chatgpt.com/?q=', extension: 'https://chromewebstore.google.com/detail/hehggadaopoacecdllhhajmbjkdcmajg' },
  { key: 'claude', name: 'Claude', chat: 'https://claude.ai/new?q=', extension: 'https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn' },
] as const
/** Each Airbnb-only field's name in a sentence. */
const AIRBNB_FIELD_LABELS: Record<(typeof AIRBNB_LISTING_ONLY_FIELD_KEYS)[number], string> = {
  name: 'airbnb_field_name', description: 'airbnb_field_description', photos: 'airbnb_field_photos', amenities: 'airbnb_field_amenities',
  max_guests: 'airbnb_field_max_guests', bedrooms: 'airbnb_field_bedrooms', bathrooms: 'airbnb_field_bathrooms', beds: 'airbnb_field_beds',
  check_in_method: 'airbnb_field_check_in_method', wifi: 'airbnb_field_wifi', directions: 'airbnb_field_directions', house_manual: 'airbnb_field_house_manual', confirmation_mode: 'airbnb_field_booking_method',
}

/**
 * What a listing screen says when Airbnb didn't take a change the host saved:
 * the assistants the signed-in member connected (both when they connected neither) update it in their
 * browser, or the host does it on Airbnb with the field's help.
 */
export function airbnbNotice(locale: string, productId: string, organizationId: string, rows: unknown[]): CatalogScreenDocument['airbnb_notice'] {
  const row = rows[0] as { chatgpt: number; claude: number } | undefined
  if (!row) return undefined
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const connected = ASSISTANTS.filter(assistant => Number(row[assistant.key]) === 1)
  return { locale, title: t('airbnb_needs_this_change_made_on_their_site'),
    body: t('blawby_can_t_send_value_1_to_airbnb_directly_your_assistant_can_do_it_for_you_in_your_browser', { value_1: '{value_1}' }),
    locked: t('airbnb_has_this_locked_unlock_it_in_the_listing_s_preferences_then_make_the_same_change'),
    fields: Object.fromEntries(AIRBNB_LISTING_ONLY_FIELD_KEYS.map(field => [field, t(AIRBNB_FIELD_LABELS[field])])) as Record<(typeof AIRBNB_LISTING_ONLY_FIELD_KEYS)[number], string>,
    // The prompt names the home with its business, and the fields of the save it follows, which the screen fills in as `{value_2}`.
    prompt: t('finish_on_airbnb_prompt_value_1_value_2', { value_1: `${productId} (organization_id ${organizationId})`, value_2: '{value_2}' }),
    assistants: (connected.length ? connected : ASSISTANTS).map(assistant => ({ label: t('update_with_value_1', { value_1: assistant.name }), chat: assistant.chat })),
    review: t('review_the_prompt_then_send_it'),
    extension: { text: t('first_time_add_the_chatgpt_or_claude_browser_extension'), links: ASSISTANTS.map(assistant => ({ label: assistant.name, url: assistant.extension })) },
    desktop_only: t('open_this_on_your_computer_to_update_airbnb'), diy_label: t('or_do_it_yourself_on_airbnb'), help_label: t('how_to_do_it'), done_label: t('done') }
}
