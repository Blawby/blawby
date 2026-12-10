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

/**
 * A screen under a product's editor as a pane: its statements, chosen from the screen's name alone, and its document from their rows. The
 * dashboard page's batch carries them, and the screen's own address reads them in one batch with the membership.
 */
export function productScreenPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null = null): MemberPane<CatalogScreenDocument> | undefined {
  const listing = bookingScreenPane(event, slug, productId, screen, locationId) ?? teamScreenPane(event, slug, productId, screen) ?? agreementScreenPane(event, slug, productId, screen)
    ?? optionsScreenPane(event, slug, productId, screen) ?? turnoverScreenPane(event, slug, productId, screen) ?? stayHomeScreenPane(event, slug, productId, screen)
    ?? offeringScreenPane(event, slug, productId, screen) ?? stayIndexScreenPane(event, slug, productId, screen, locationId)
  const leaf = listing ? null : productLeaf(event, slug, productId, screen)
  const pane = leaf || productFieldScreen(screen) ? productReadPane(event, slug, productId, screen, locationId, leaf) : listing
  // The editor opens a leaf beside it on a wide screen, which its rows choose: that leaf is drawn from the editor's own product read.
  const opens = screen === 'index' || screen === 'arrival' ? { opens: () => openedLeafPane(event, slug, productId) } : {}
  if (!pane) return undefined
  const own = pane.statements.length
  return { ...pane, ...opens, statements: [...pane.statements, CONNECTED_ASSISTANTS], read: async (resources, at) => ({
    ...await pane.read({ ...resources, rows: resources.rows.slice(0, own) }, at), airbnb_notice: airbnbNotice(applicationLocale(event), productId, resources.rows[own]!.results) }) }
}

/** A leaf drawn from the product's editor read: a home's publication and listing leaves, and any listing's photos. */
const productLeaf = (event: H3Event, slug: string, productId: string, screen: string) =>
  stayPublicationLeaf(event, slug, productId, screen) ?? photoLeaf(event, slug, productId, screen) ?? productLeafScreen(event, slug, productId, screen)

/**
 * A product's screen read on its own: the pane the page's batch carries, its statements read with the membership in one batch. The business is
 * named by its slug, or by its id as released iOS builds address the editor. A pane's statements are chosen from the screen alone, so for an id
 * the slug read in that batch names the document's links.
 */
export async function readProductScreen(event: H3Event, business: { slug: string } | { id: string }, productId: string, screen: string, locationId: string | null = null): Promise<CatalogScreenDocument> {
  const planned = productScreenPane(event, 'slug' in business ? business.slug : business.id, productId, screen, locationId)
  if (!planned) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  const resources = await readDashboardMemberResources(event, 'slug' in business ? business : business.id, planned.statements)
  if ('slug' in business) return planned.read(resources)
  const pane = productScreenPane(event, resources.organization.slug, productId, screen, locationId)!
  if (JSON.stringify(pane.statements) !== JSON.stringify(planned.statements)) throw new Error(`The ${screen} screen's statements depend on the business's slug`)
  return pane.read(resources)
}

/**
 * A screen drawn from the product's one editor read: a field at `locationId`'s scope is the offering's own field document, or for a home that has
 * none the listing leaf of the same name; any other listing leaf is the product's. The leaf's statements ride in the same batch.
 */
function productReadPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null, leaf: ProductReadLeaf | null): MemberPane<CatalogScreenDocument> {
  const field = productFieldScreen(screen)
  const product = prepareDashboardProductRead(productId)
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
  return { slug, statements: [...product.queries, CONNECTED_ASSISTANTS], read: async (resources, at) => {
    const assistants = resources.rows.at(-1)!.results
    resources = { ...resources, rows: resources.rows.slice(0, -1) }
    const query = new URL(at!, 'https://dashboard.local').searchParams
    const screen = query.get('screen') ?? ''
    const locationId = query.get('location_id')
    const field = productFieldScreen(screen)
    const leaf = productLeaf(event, slug, productId, screen)
    if (!field && (!leaf || leaf.statements.length)) return readProductScreen(event, { slug }, productId, screen, locationId)
    const read = await product.read(resources.rows, { ...resources, locale: applicationLocale(event) }, field ? locationId : null)
    return { ...await productScreenFrom(read, resources, screen, leaf), airbnb_notice: airbnbNotice(applicationLocale(event), productId, assistants) }
  } }
}

/** The AI assistants the reader has connected to Blawby, by the redirect of each OAuth client they consented to, the latest first. */
const CONNECTED_ASSISTANTS = { query: `SELECT c.redirectUris AS redirect_uris FROM oauthConsent k JOIN oauthClient c ON c.id = k.clientId AND c.disabled = 0
  WHERE k.userId = (SELECT user_id FROM viewer) ORDER BY k.updatedAt DESC`, params: [] }
/** Each assistant's chat, which takes a first message in `q`. */
const ASSISTANTS = [{ name: 'ChatGPT', host: 'chatgpt.com', chat: 'https://chatgpt.com/?q=' }, { name: 'Claude', host: 'claude.ai', chat: 'https://claude.ai/new?q=' }] as const

/** What a listing screen says when Airbnb didn't take a change the host saved, and the reader's connected assistant to finish it there. */
export function airbnbNotice(locale: string, productId: string, consents: unknown[]): NonNullable<CatalogScreenDocument['airbnb_notice']> {
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const redirects = consents.flatMap(row => JSON.parse(String((row as { redirect_uris: unknown }).redirect_uris)) as string[])
  const assistant = redirects.map(uri => ASSISTANTS.find(candidate => new URL(uri).hostname === candidate.host)).find(Boolean)
  return { title: t('airbnb_didn_t_get_this_change'), locked: t('airbnb_has_this_locked_unlock_it_in_the_listing_s_preferences_then_make_the_same_change'),
    unlocked: t('airbnb_doesn_t_let_blawby_change_this_make_the_same_change_on_airbnb'), open_label: t('open_on_airbnb'), done_label: t('done'), help_label: t('do_it_yourself'),
    ...assistant && { assistant: { label: t('finish_with_value_1', { value_1: assistant.name }), url: assistant.chat + encodeURIComponent(t('finish_on_airbnb_prompt_value_1', { value_1: productId })) } } }
}
