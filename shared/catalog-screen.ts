import { z } from 'zod/mini'
import './zod'
import { calendarDate, homeCalendarScopeSchema } from './home-calendar-viewport'
import { calendarPresentationSchema, dashboardDocumentReferenceSchema, dashboardPresentationSchema, dashboardReadAheadSchema } from './dashboard-presentation-contract'
import type { DashboardDocumentLink } from './dashboard-presentation'
import { notificationControlSchema } from './device-notifications'
import { insightsIndexSchema } from './insights-contract'
import { memberSchedulingSettingsSchema } from './member-scheduling'
import { parseOpeningHours, parseSpecialHours, type OpeningHours, type SpecialHours } from './reservation-hours'
import type { ConversationPage } from './messages-contract'
import { listingScreenEndpoint } from './catalog-routes'
import { PRODUCT_KINDS } from './product-kinds'
import { ARTICLE_INSERTS } from './article-blocks'

export {
  bookingScreenEndpoint, catalogFilterLink, catalogMenuLink, contentScreenEndpoint, listingScreenEndpoint,
  locationsScreenEndpoint, productCreateEndpoint, purchaseScreenEndpoint, stayHomeSetupEndpoint, websiteScreenEndpoint,
  type ContentLeaf, type LocationLeaf,
} from './catalog-routes'

/** The listing fields Airbnb takes only on its own site: a save of one is finished there, by the host or their assistant. */
export const AIRBNB_LISTING_ONLY_FIELD_KEYS = ['name', 'description', 'photos', 'amenities', 'max_guests', 'bedrooms', 'bathrooms', 'beds', 'check_in_method', 'wifi', 'directions', 'house_manual', 'confirmation_mode'] as const
export const AIRBNB_ONLY_FIELD_KEYS = [...AIRBNB_LISTING_ONLY_FIELD_KEYS, 'date_cancellation_policy'] as const
export type AirbnbOnlyField = typeof AIRBNB_ONLY_FIELD_KEYS[number]

/** The blocks a writer can put at the cursor of a text block, as the Vue editor offered them. */
export const SPLIT_BLOCK_TYPES = ['image', 'faq', 'how_to', 'subscribe'] as const
export type SplitBlockType = typeof SPLIT_BLOCK_TYPES[number]

export const activationTermsSchema = z.object({
  plan: z.string(), currency: z.string(), amount_minor: z.int().check(z.nonnegative()), unit_amount_minor: z.int().check(z.nonnegative()),
  trial_end: z.nullable(z.string()), period_end: z.nullable(z.string()),
})
export const activationReviewSchema = z.object({
  title: z.string(), detail: z.string(), submit_label: z.nullable(z.string()), billing_label: z.nullable(z.string()), cancel_label: z.string(),
  terms: activationTermsSchema,
})
export type ActivationReview = z.infer<typeof activationReviewSchema>

/** A status pill; one that names a step to take opens it. */
const catalogBadgeSchema = z.object({ label: z.string(), tone: z.enum(['success', 'neutral', 'warning', 'error']), dot_only: z.optional(z.literal(true)), to: z.optional(z.string()) })

const catalogChoiceSchema = z.object({ id: z.string(), label: z.string(), summary: z.optional(z.string()), image: z.optional(z.nullable(z.string())) })
const catalogListEditSchema = z.object({
  kind: z.literal('catalog_list_edit'), mode: z.enum(['order', 'add', 'remove', 'move']), resource: z.enum(['sections', 'items']),
  label: z.string(), title: z.string(), save_label: z.string(), cancel_label: z.string(), path: z.optional(z.string().check(z.startsWith('/api/editor/organizations/'))),
  selected_ids: z.optional(z.array(z.string()).check(z.minLength(1))), expected_ids: z.array(z.string()), choices: z.array(catalogChoiceSchema), collection_id: z.optional(z.string()), location_id: z.optional(z.nullable(z.string())),
  targets: z.optional(z.array(z.extend(catalogChoiceSchema, { expected_ids: z.array(z.string()), path: z.optional(z.string().check(z.startsWith('/api/editor/organizations/'))) }))),
  labels: z.object({
    select: z.optional(z.string()), select_target: z.optional(z.string()), search: z.optional(z.string()), empty: z.optional(z.string()),
    up: z.optional(z.string()), down: z.optional(z.string()), use_current: z.optional(z.string()),
  }),
  create: z.optional(z.object({ label: z.string(), to: z.string(), document: z.optional(dashboardDocumentReferenceSchema),
    native: z.optional(z.string()), query: z.optional(z.record(z.string(), z.string())),
  })),
})
export type CatalogListEdit = z.infer<typeof catalogListEditSchema>

const deleteCatalogSectionSchema = z.object({
  kind: z.literal('delete_catalog_section'), label: z.string(), title: z.string(), detail: z.string(), cancel_label: z.string(),
  path: z.string().check(z.startsWith('/api/editor/organizations/')), collection_id: z.string(), return_to: z.optional(z.string()),
  return_document: z.optional(dashboardDocumentReferenceSchema),
})
export type DeleteCatalogSection = z.infer<typeof deleteCatalogSectionSchema>

/** What is asked before a change that cannot be undone; `{value_1}` in its title or detail is the count a bulk action is about to change. */
const confirmationSchema = z.object({ title: z.string(), detail: z.string(), confirm_label: z.string(), cancel_label: z.string() })
const catalogScreenActionSchema = z.discriminatedUnion('kind', [
  catalogListEditSchema, deleteCatalogSectionSchema,
  z.object({ kind: z.literal('remove_product_location'), label: z.string(), title: z.string(), detail: z.string(), cancel_label: z.string(),
    path: z.string().check(z.startsWith('/api/editor/organizations/')), product_id: z.string(), location_id: z.string(), return_to: z.string(),
    return_document: dashboardDocumentReferenceSchema }),
  z.object({ kind: z.literal('review_home_activation'), label: z.string(), quote_path: z.string(), submit_path: z.string(), billing_to: z.string(), airbnb_to: z.string(),
    targets: z.array(z.object({ product_id: z.string(), label: z.string(), airbnb_listing_ids: z.array(z.string()) })).check(z.minLength(1)) }),
  z.object({ kind: z.literal('set_device_appearance'), label: z.string(), value: z.enum(['system', 'light', 'dark']) }),
  /** Better Auth makes this business the session's active organization, then the post-login route opens it (carrying a checkout plan or a page the reader asked for). */
  z.object({ kind: z.literal('enter_organization'), label: z.string(), organization_id: z.string(), plan: z.optional(z.string()), redirect: z.optional(z.string()) }),
  z.object({ kind: z.literal('switch_workspace'), label: z.string(), organization_id: z.nullable(z.string()), to: z.string() }),
  z.object({ kind: z.literal('sign_out'), label: z.string(), confirmation: z.string(), cancel_label: z.string() }),
  /** `to` is the invitation screen, with `{id}` the invitation id read from the pasted link. */
  z.object({ kind: z.literal('join_invitation'), label: z.string(), input_label: z.string(), submit_label: z.string(), cancel_label: z.string(), error: z.string(), to: z.string().check(z.includes('{id}')) }),
  z.object({ kind: z.literal('delete_workspace'), label: z.string(), confirmation: z.string(), confirmation_label: z.string(),
    confirmation_value: z.literal('DELETE'), cancel_label: z.string(), organization_id: z.string(), return_path: z.string() }),
  z.object({ kind: z.literal('link_login_provider'), label: z.string(), provider: z.enum(['apple', 'google']), return_path: z.string() }),
  z.object({ kind: z.literal('revoke_login_session'), label: z.string(), token: z.string() }),
  /** Connecting a provider account for an integration: Better Auth links it (`linkSocial`), then returns to `return_path` naming the linked account. */
  z.object({ kind: z.literal('connect_integration'), label: z.string(), provider: z.enum(['google', 'facebook', 'discord', 'instagram']), scopes: z.array(z.string()), params: z.record(z.string(), z.string()), return_path: z.string().check(z.startsWith('/dashboard/')) }),
  /** A Vrbo home authorised in Channex's own page: ask Channex to prepare it, open its page, then read the home's connection again when the host is done. */
  z.object({ kind: z.literal('channex_setup'), label: z.string(), product_id: z.string(), start_path: z.string().check(z.startsWith('/api/')), complete_path: z.string().check(z.startsWith('/api/')), done_label: z.string(), preparing: z.string() }),
  /** Better Auth's admin impersonation: the host holding the session acts as this person, opening their business when one is named. */
  z.object({ kind: z.literal('impersonate_user'), label: z.string(), user_id: z.string(), organization_id: z.optional(z.string()) }),
  z.object({ kind: z.literal('request_password_reset'), label: z.string(), to: z.literal('/forgot-password'), email: z.string(), notice: z.string() }),
  z.object({ kind: z.literal('reauthenticate'), label: z.string(), return_path: z.string() }),
  z.object({ kind: z.literal('delete_account'), label: z.string(), confirmation: z.string(), confirmation_label: z.string(),
    confirmation_value: z.literal('DELETE'), cancel_label: z.string(), requires_password: z.boolean(), password_label: z.string(),
    linked_apple: z.boolean(), apple_help: z.optional(z.object({ label: z.string(), to: z.url() })) }),
  /** One request the business's own operation takes (publish a language, delete a redirect): confirmed if it names a confirmation, then the document is read again. */
  z.object({ kind: z.literal('request'), label: z.string(),
    requests: z.array(z.object({ path: z.string().check(z.startsWith('/api/')), method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']), body: z.optional(z.record(z.string(), z.unknown())) })).check(z.minLength(1)),
    confirm: z.optional(confirmationSchema),
    /** Where to go once they succeed, for a request that removes the screen it was made from. */
    return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))),
    /** The key of a URL in the last response to open once they succeed: a payment page the server just created. */
    open_response_url: z.optional(z.string()),
    copy_response_value: z.optional(z.string()),
    /** What the screen says once they succeed, as Vue's billing services said who will be in touch. */
    success_label: z.optional(z.string()) }),
  /** A file the reader saves: a CSV the server wrote (`text`) or one an endpoint answers with (`path`). */
  z.object({ kind: z.literal('download'), label: z.string(), filename: z.string(), path: z.optional(z.string().check(z.startsWith('/api/'))), text: z.optional(z.string()) }),
  /** Better Auth Stripe's subscription calls, made by the host that holds the session: checkout (a plan change), restoring a cancelled plan, Stripe's billing portal. */
  z.object({ kind: z.literal('start_checkout'), label: z.string(), plan: z.string(),
    /** The screen that follows the purchase; without one it is Plan and billing. Leaving Stripe unpaid returns to the screen the checkout was started on. */
    return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))) }),
  z.object({ kind: z.literal('restore_subscription'), label: z.string() }),
  z.object({ kind: z.literal('open_stripe_billing_portal'), label: z.string() }),
  z.object({ kind: z.literal('open_billing_portal'), label: z.string(), path: z.string(), return_path: z.string() }),
  /** The document's itinerary, printed or saved as a PDF by the device. */
  z.object({ kind: z.literal('print_itinerary'), label: z.string() }),
])
export type CatalogScreenAction = z.infer<typeof catalogScreenActionSchema>

const chartColor = z.string().check(z.regex(/^#[0-9a-f]{6}$/i))
const chartPercent = z.number().check(z.gte(0)).check(z.lte(100))
/**
 * Bars by period, each split into its sources. A full chart names what it shows (`label`), writes its axis down the right edge (`ticks`, top first) and labels each bar;
 * a bar with `to` opens that period, and `selected` is the one shown. A chart without labels is one period's sources side by side, a picture under its total.
 */
const catalogChartSchema = z.object({
  height: z.number().check(z.positive()), gap: z.number().check(z.nonnegative()), label: z.optional(z.string()), ticks: z.optional(z.array(z.string())),
  /** The buttons at either end of a full chart's periods opening the period before and after the selected one; on a narrow screen it shows five bars around that one. */
  previous_label: z.optional(z.string()), next_label: z.optional(z.string()), previous_to: z.optional(z.string()), next_to: z.optional(z.string()),
  /** Where zero sits, as a percent of the height from the top, when a bar goes below it; each bar's `height` rises from there and its `below` falls from it. */
  zero: z.optional(chartPercent),
  bars: z.array(z.object({
    height: chartPercent, segments: z.array(z.object({ height: chartPercent, light: chartColor, dark: chartColor, outlined: z.optional(z.literal(true)) })),
    label: z.optional(z.string()), spoken: z.optional(z.string()), selected: z.optional(z.literal(true)), below: z.optional(chartPercent),
    to: z.optional(z.string()), document: z.optional(dashboardDocumentReferenceSchema),
  })),
  /** Lines drawn over the bars' periods, as Vue's earnings comparison: each a series of heights, a period with none (still to come and not shown) left out of its line, and dashed from the `dashed_from`th on. */
  lines: z.optional(z.array(z.object({ label: z.string(), points: z.array(z.nullable(chartPercent)), light: chartColor, dark: chartColor, dashed_from: z.optional(z.int().check(z.nonnegative())) }))),
})
const catalogDialogSchema = z.object({
  title: z.string(), steps: z.array(z.object({ label: z.string(), detail: z.string(), icon: z.string(), symbol: z.string() })),
  action: z.object({ label: z.string(), to: z.string(), native: z.optional(z.string()) }), price_line: z.string(),
})

const catalogItinerarySchema = z.object({
  title: z.string(), organization_name: z.string(), address: z.nullable(z.string()), photo_url: z.nullable(z.string()), host_name: z.nullable(z.string()),
  party_size: z.int().check(z.positive()), confirmation_code: z.string(), paid: z.array(z.object({ amount: z.int(), currency: z.string() })),
  schedule: z.discriminatedUnion('unit', [
    z.object({ unit: z.literal('nights'), check_in_date: z.string(), check_out_date: z.string(), check_in_time: z.nullable(z.string()), check_out_time: z.nullable(z.string()) }),
    z.object({ unit: z.literal('slot'), starts_at: z.string(), ends_at: z.string(), timezone: z.string() }),
  ]),
  house_manual: z.optional(z.nullable(z.string())), house_rules: z.optional(z.array(z.string())),
})
export type CatalogItinerary = z.infer<typeof catalogItinerarySchema>

/** A place's map, as Airbnb's listing location: the saved pin, or with `approximate` the public area around it (shared/public-area.ts), and an Adjust action opening the row's `to`. */
const catalogRowMapSchema = z.object({
  /** The saved pin, drawn as it is: the card never looks a place up. */
  pin: z.object({ latitude: z.number(), longitude: z.number() }), approximate: z.boolean(),
  style_url: z.url(), adjust_label: z.string(), loading_label: z.string(), failed_label: z.string(),
})

const catalogRowSchema = z.object({
  stat_card: z.optional(z.object({ verified: z.boolean(), figures: z.array(z.object({ value: z.string(), label: z.string() })).check(z.maxLength(3)) })),
  paragraph: z.optional(z.literal(true)),
  id: z.string(), label: z.string(), summary: z.optional(z.string()),
  map: z.optional(catalogRowMapSchema),
  /** A link that opens the explanation supplied with this document. */
  explanation: z.optional(z.object({ title: z.string(), detail: z.string(), close_label: z.string() })),
  /** Shows the row as a switch in this state; turning it runs the row's request action. */
  checked: z.optional(z.boolean()),
  /** The row acts on the saved document, so while the form above has unsaved changes it waits, showing this instead of its summary. */
  needs_saved: z.optional(z.string()),
  /** The label is a section heading of the screen (level 2), not a row that opens something. */
  heading: z.optional(z.literal(true)),
  /** The label is small words under the card before it, as Airbnb's "Service animals stay for free.": its `value` is the link that opens its `external_url`. */
  footnote: z.optional(z.literal(true)),
  /** A heading's people as overlapping round pictures (a name's first letter without one), then how many more there are. */
  avatars: z.optional(z.array(z.object({ label: z.string(), image: z.nullable(z.string()) }))), avatars_more: z.optional(z.object({ label: z.string(), spoken: z.string() })),
  /** The heading opens a person's record: their picture large and centred, then their name, as Airbnb's reservation. With an `icon` it opens a sum of money instead: the mark, checked when its status is success, over the amount. A person's `image` is what they booked, a small square over the corner of their picture. */
  portrait: z.optional(z.literal(true)),
  /** One line of a sum of money: small, its amount at the end; the `total` closes it under a rule. */
  ledger: z.optional(z.enum(['line', 'total'])),
  /** Pressing the row scrolls the screen to the group with this id. */
  jump: z.optional(z.string()),
  /** This instant is shown in the viewer's device time zone, in the document's locale. */
  local_timestamp: z.optional(z.object({ at: z.iso.datetime(), locale: z.string() })),
  search_text: z.optional(z.string()), lines: z.optional(z.array(z.string())), value: z.optional(z.string()), value_detail: z.optional(z.string()), value_align: z.optional(z.literal('end')),
  /** `quiet` is the full-width grey button under a list, as Airbnb's View all. */
  button: z.optional(z.enum(['primary', 'quiet'])),
  /** A primary row drawn but not yet pressable, as an agreement whose requirements are not all met. */
  disabled: z.optional(z.literal(true)),
  /** A card's `value` is its large figure at the foot, under its label and summary, as Airbnb's Menu Earnings. */
  value_style: z.optional(z.literal('figure')),
  /** A banner on the muted tint rather than the card colour, as Airbnb's Menu "Create a new listing". */
  filled: z.optional(z.literal(true)),
  pill_action: z.optional(z.literal(true)),
  wide_only: z.optional(z.literal(true)),
  selected_marker: z.optional(z.literal(true)),
  eyebrow: z.optional(z.string()), icon: z.optional(z.string()), symbol: z.optional(z.string()),
  optional_detail: z.optional(z.boolean()), image: z.optional(z.nullable(z.string())), image_fit: z.optional(z.enum(['contain', 'cover'])),
  external_url: z.optional(z.nullable(z.string())), copy_value: z.optional(z.string()), to: z.optional(z.string()),
  /** `summary`: Vue's month surface: the label, the total in large type and its period centred over the months' chart, its columns as a legend, then its `open_label` button. */
  /** `report`: with a chart, its heading and chart stand on the page and its legend and switch in a card under them, as Airbnb's Performance. */
  /** `money`: a row drawn as Airbnb's upcoming payout: its `eyebrow` day, its value in large type and its summary led by a dot in its status, the person at the end. */
  card_style: z.optional(z.enum(['report', 'summary', 'banner', 'offer', 'money'])), image_size: z.optional(z.number().check(z.positive())),
  /** Parts of a card opened by their label, each its rows and then the screen behind them. */
  details: z.optional(z.array(z.object({ label: z.string(), rows: z.array(z.object({ label: z.string(), value: z.string(), total: z.optional(z.literal(true)) })), link: z.optional(z.object({ label: z.string(), to: z.string() })) }))),
  switch_link: z.optional(z.object({ label: z.string(), hint: z.optional(z.string()), value: z.boolean(), to: z.string() })),
  leading_icon: z.optional(z.literal(true)),
  chart: z.optional(catalogChartSchema), dialog: z.optional(catalogDialogSchema),
  /** The person an avatar's initial is for, where the row's label is a sentence about them. */
  avatar_name: z.optional(z.string()),
  avatar: z.optional(z.literal(true)), photos: z.optional(z.array(z.string())), photo_summary: z.optional(z.string()),
  /** An avatar's corner mark, as the channel a stay was booked through, and the party beyond this person as "+N" beside it, as Vue's reservation. */
  avatar_mark: z.optional(z.object({ url: z.string(), label: z.string() })), avatar_more: z.optional(z.object({ text: z.string(), label: z.string() })),
  /** A legend dot before the label, the colour of the row's part of the screen's chart in each scheme. */
  swatch: z.optional(z.object({ light: z.string(), dark: z.string() })),
  remove: z.optional(z.object({ label: z.string(), to: z.string(), document: dashboardDocumentReferenceSchema })), badge: z.optional(catalogBadgeSchema), authorization: z.optional(z.string()), group: z.optional(z.string()), plan: z.optional(z.nullable(z.string())),
  native: z.optional(z.string()), display_url: z.optional(z.nullable(z.string())),
  kind_options: z.optional(z.array(z.object({ value: z.enum(PRODUCT_KINDS), label: z.string() }))),
  replace: z.optional(z.boolean()), append: z.optional(z.literal(true)), append_group: z.optional(z.string()), query: z.optional(z.record(z.string(), z.string())),
  /** The row's state in its tone: a list row's words and icon take the colour, an editor card leads its label with a dot of it. */
  status: z.optional(z.enum(['success', 'neutral', 'warning', 'error'])), placeholder: z.optional(z.boolean()),
  /** Long words shown to this many lines, with `more` to show the rest, as a host's directions or house manual. */
  clamp: z.optional(z.object({ lines: z.int().check(z.positive()), more: z.string() })),
  /** `title`: the summary is the record's own title, shown at title size. `email`: it is an email address, read whole and wrapped after its "@" or a ".", never inside a word. */
  summary_style: z.optional(z.enum(['title', 'email'])),
  hero: z.optional(z.literal(true)),
  label_lines: z.optional(z.int().check(z.positive())),
  summary_lines: z.optional(z.int().check(z.positive())),
  /** The summary as labelled values side by side, such as check-in beside checkout. */
  /** On a `summary` card, each is a legend line led by a dot in its part's colour (none for a value the chart doesn't draw). */
  columns: z.optional(z.array(z.object({ label: z.string(), value: z.string(), light: z.optional(chartColor), dark: z.optional(chartColor), outlined: z.optional(z.literal(true)), total: z.optional(z.literal(true)) }))),
  /** A full-width button at the card's foot opening its `to`, in place of the whole card being a link; on a row, the small grey button at its end, or an outlined one under a person's (`avatar`). */
  open_label: z.optional(z.string()),
  /** The first few of a record's chosen features, each with its picture, then a line naming how many more there are. */
  /** A feature with a summary is a record's preview, as Vue's recent articles: its picture, or its icon (a Nuxt UI class) on a muted tile, beside its title over its summary. */
  status_rows: z.optional(z.array(z.object({ id: z.string(), label: z.string(), badge: catalogBadgeSchema, to: z.optional(z.string()) }))),
  features: z.optional(z.array(z.object({ label: z.string(), icon: z.optional(z.string()), summary: z.optional(z.string()), image: z.optional(z.nullable(z.string())) }))), more_label: z.optional(z.string()),
  /** A line under a card's pictures, led by a dot in its status colour, as Vue's note of the pages' tasks. */
  note: z.optional(z.object({ label: z.string(), status: z.enum(['success', 'neutral', 'warning']) })),
  /** Choices the action opens in place of going anywhere itself, such as adding photos or a room, or a photo's moves in its grid. Each goes somewhere or makes its request; one that cannot apply is drawn off. */
  menu: z.optional(z.array(z.object({ id: z.string(), label: z.string(), icon: z.optional(z.string()), to: z.optional(z.string()), document: z.optional(dashboardDocumentReferenceSchema),
    action: z.optional(catalogScreenActionSchema), disabled: z.optional(z.literal(true)) }))),
  /** What the row's own ••• menu is called, for a tile whose menu floats over its picture. */
  menu_label: z.optional(z.string()),
  /** On a tile: the choice between off (✕) and on (✓), neither selected where the records the tile stands for differ. */
  segments: z.optional(z.array(z.object({ id: z.enum(['off', 'on']), label: z.string(), selected: z.optional(z.literal(true)), action: catalogScreenActionSchema }))),
  /** The value before what lowered it, struck through beside it. */
  struck_value: z.optional(z.string()),
  outlined: z.optional(z.literal(true)), inline_action: z.optional(catalogScreenActionSchema),
  screen: z.optional(z.literal(true)), document: z.optional(dashboardDocumentReferenceSchema), action: z.optional(catalogScreenActionSchema),
  remove_action: z.optional(deleteCatalogSectionSchema),
  device_value: z.optional(z.literal('appearance')),
  device_value_labels: z.optional(z.object({ system: z.string(), light: z.string(), dark: z.string() })),
})
export type CatalogRow = z.infer<typeof catalogRowSchema>

/** What a screen's `rows_from` request answers: provider rows, and the labels of the groups they join. */
export const catalogRowsFromSchema = z.object({ rows: z.array(catalogRowSchema), group_labels: z.optional(z.record(z.string(), z.string())) })
export type CatalogRowsFrom = z.infer<typeof catalogRowsFromSchema>

/** What a screen's `values_from` request answers: a stored value for each field it names, null when nothing is stored. */
export const catalogValuesFromSchema = z.record(z.string(), z.nullable(z.string()))
export type CatalogValuesFrom = z.infer<typeof catalogValuesFromSchema>

export const uploadLimit = { max_bytes: z.int().check(z.positive()), too_large_label: z.string().check(z.minLength(1)) }
export type UploadLimit = { max_bytes: number; too_large_label: string }
export type PhotoUploadLimit = UploadLimit & { unreadable_label: string }
const photoUploadLimit = { ...uploadLimit, unreadable_label: z.string().check(z.minLength(1)) }

const editLabels = { label: z.string(), cancel_label: z.string(), method: z.literal('POST') }
const catalogFieldEditSchema = z.discriminatedUnion('kind', [
  z.object({ ...editLabels, kind: z.literal('upload_avatar'), path: z.literal('/api/user/avatar'),
    field: z.literal('file'), ...uploadLimit,
    remove: z.optional(z.object({ label: z.string(), path: z.literal('/api/auth/update-user'), field: z.literal('image') })) }),
  z.object({ ...editLabels, kind: z.literal('update_profile_name'), path: z.literal('/api/auth/update-user'), save_label: z.string() }),
  z.object({ ...editLabels, kind: z.literal('verify_phone_number'), path: z.literal('/api/auth/phone-number/send-otp'), save_label: z.string(),
    verify: z.object({ path: z.literal('/api/auth/phone-number/verify'), title: z.string(), detail: z.string(), label: z.string(),
      code_label: z.string(), code_length: z.int().check(z.positive()) }) }),
])

const formBodySchema = z.record(z.string(), z.unknown())
/** A large editable figure. A rate preview uses the same major amount and percentage as the draft. */
const figureSchema = z.object({
  result_hero: z.optional(z.literal(true)),
  step: z.optional(z.number().check(z.positive())),
  signed_percent: z.optional(z.literal(true)),
  money: z.optional(z.object({ locale: z.string(), currency: z.string(), caption: z.optional(z.string()) })),
  range: z.optional(z.object({ min: z.number(), max: z.number(), step: z.number().check(z.positive()), initial: z.optional(z.number()) })),
  consequence: z.optional(z.intersection(z.object({
    label: z.string(), unit_label: z.optional(z.string()), locale: z.string(), currency: z.string(),
    nights: z.int().check(z.positive()), saved_percent: z.optional(z.number()), discount: z.optional(z.literal(true)),
  }), z.union([z.object({ base_field: z.string() }), z.object({ base_price_minor: z.nullable(z.int().check(z.nonnegative())) })]))),
  help: z.optional(z.object({ label: z.string(), to: z.string() })),
})
const richTextLabelsSchema = z.object({ bold: z.string(), italic: z.string(), link: z.string(), link_url: z.string(), remove_link: z.string(), apply: z.string(), heading_2: z.string(), heading_3: z.string(),
  quote: z.string(), bulleted_list: z.string(), numbered_list: z.string(), divider: z.string(), insert: z.string(), unavailable: z.string(), split_failed: z.string() })
const catalogFieldSchema = z.object({
  key: z.string(), label: z.string(), value: z.string(),
  icon: z.optional(z.string()),
  allow_internal_path: z.optional(z.literal(true)),
  kind: z.enum(['text', 'email', 'phone', 'textarea', 'number', 'money', 'time', 'toggle', 'select', 'radio', 'url', 'tags', 'photos', 'pin', 'place', 'photo', 'upload', 'date', 'datetime', 'order', 'palette', 'navigation', 'options', 'records', 'rich_text', 'text_file', 'article_blocks']),
  /** A yes-or-no answer drawn as a round × and ✓ beside its label, the choices other than `none` in order; pressing the chosen one again chooses `none`. */
  accepted_value: z.optional(z.string()), secret: z.optional(z.literal(true)),
  text_file: z.optional(z.object({ choose_label: z.string(), failure_label: z.string(), max_bytes: z.int().check(z.positive()) })),
  pair: z.optional(z.object({ none: z.string() })),
  selected_features_only: z.optional(z.literal(true)),
  choice_layout: z.optional(z.enum(['cards', 'tiles', 'compact', 'switch'])),
  joined: z.optional(z.literal(true)),
  /** The field's name inside its own frame, as Airbnb's property sheet; `start` and `end` are the two halves of one frame, a size beside its unit. */
  boxed: z.optional(z.enum(['alone', 'start', 'end'])),
  separated: z.optional(z.literal(true)),
  choices: z.optional(z.array(z.object({ value: z.string(), label: z.string(), group: z.optional(z.string()), description: z.optional(z.string()),
    /** How the choice reads inside the field summary's sentence, where its label's casing would be wrong ("check-in" for "Check-in"). */
    sentence_label: z.optional(z.string()),
    /** A choice shown for what it is but not chosen here: its description says why. */
    disabled: z.optional(z.literal(true)),
    /** A plan card’s price and included features. */
    price: z.optional(z.string()), features: z.optional(z.array(z.string())), icon: z.optional(z.string()), image: z.optional(z.nullable(z.string())), body: z.optional(formBodySchema),
    /** Choosing this fills these other fields: a month of a ledger fills the amount still due. */
    sets: z.optional(z.record(z.string(), z.string())) }))),
  /** Each rule another field must meet for this one to show: one of `values` chosen there, anything written there or in this field itself (`filled`), so what someone wrote stays when they clear the other, or at least `min_count` of its list chosen, as a group conversation's name once two teammates are in it. */
  visible_when: z.optional(z.array(z.union([z.object({ field: z.string(), values: z.array(z.string()).check(z.minLength(1)),
    /** Another field whose value holds the rule too. */
    or: z.optional(z.object({ field: z.string(), values: z.array(z.string()) })) }), z.object({ field: z.string(), min_count: z.int().check(z.positive()) }), z.object({ field: z.string(), filled: z.literal(true) })]))),
  /** The body key the value is sent under, where it is not the field's own key. */
  submit: z.optional(z.object({ key: z.string(), format: z.enum(['text', 'integer_list']), copy: z.optional(z.record(z.string(), z.string())) })),
  values: z.optional(z.array(z.string())), min_items: z.optional(z.int().check(z.positive())), max_items: z.optional(z.int().check(z.positive())),
  optional: z.optional(z.boolean()), disabled: z.optional(z.boolean()), zero_allowed: z.optional(z.literal(true)), min: z.optional(z.number()), max: z.optional(z.number()), minor_digits: z.optional(z.int().check(z.gte(0)).check(z.lte(4))), max_length: z.optional(z.int().check(z.positive())), trim: z.optional(z.literal(true)),
  whole_number: z.optional(z.literal(true)),
  excluded_numbers: z.optional(z.object({ values: z.array(z.number()), label: z.string() })),
  /** Amounts a money field between its bounds still refuses, in minor units, each with what to enter instead. */
  excluded_ranges: z.optional(z.array(z.object({ from: z.int(), to: z.int(), label: z.string() }))),
  /** The least step between two amounts a money field takes, in minor units, with what to enter instead of one between them. */
  amount_step: z.optional(z.object({ minor: z.int().check(z.positive()), label: z.string() })),
  /** What a money field's amount also does from this many minor units up, said under it only then. */
  amount_note: z.optional(z.object({ from: z.int(), label: z.string() })),
  /** Needed once the other field has a value, as a size its unit; the label says so under this one. */
  required_with: z.optional(z.object({ field: z.string(), label: z.string() })),
  /** A number no higher than the other field's, as a home's floor in its building. */
  at_most: z.optional(z.object({ field: z.string(), label: z.string() })),
  /** Sent only once changed; until then the request keeps the stored value its base carries, as a timestamp its picker shows as a day. */
  keep_stored: z.optional(z.literal(true)),
  /** A choice whose value is a number, as a heading's size, is sent as one. */
  numeric: z.optional(z.literal(true)),
  empty_as_null: z.optional(z.literal(true)), section: z.optional(z.literal('details')), placeholder: z.optional(z.string()), remaining_label: z.optional(z.string()), display_url: z.optional(z.nullable(z.string())),
  playback_url: z.optional(z.nullable(z.string())), hint: z.optional(z.string()), timezone: z.optional(z.string()),
  /** What the field is for, between its label and its control; keyed by the field's own value where each choice means something else. */
  description: z.optional(z.union([z.string(), z.record(z.string(), z.string())])),
  /** Beside the label, the screen its choices are managed on. */
  manage_link: z.optional(z.object({ label: z.string(), to: z.string() })),
  /** A line under the control: the zone its times are in. */
  note: z.optional(z.string()),
  /** A number's common values as chips above it, each setting the number; an empty value clears it. */
  presets: z.optional(z.array(z.object({ label: z.string(), value: z.string() }))),
  /** The words under the control when its value cannot be saved: a money amount it cannot read, a link that is not https. */
  invalid_label: z.optional(z.string()),
  /** The unit after the value, inside the field: a money field's currency, or kg, cm or %. */
  suffix: z.optional(z.string()),
  /** The currency's sign before the amount, inside the field. */
  prefix: z.optional(z.string()),
  /** A phone field's country picker, as Vue's PhoneInput: its label, its search box's and its empty choice's names, and the country it starts on where the number names none. */
  phone: z.optional(z.object({ country_label: z.string(), search_label: z.string(), code_label: z.string(), country: z.optional(z.string().check(z.length(2))) })),
  figure: z.optional(figureSchema),
  /**
   * Edit the value directly. `counted` text shows its count above it from the start, as Airbnb's title and description; other text only near its limit,
   * by Save. The localized `counter` names `{remaining}` and `{limit}`; `over_limit` names `{over}` and `{limit}`.
   */
  text_editor: z.optional(z.object({ counted: z.optional(z.literal(true)), counter_limit: z.optional(z.int().check(z.positive())), counter: z.optional(z.string()), over_limit: z.optional(z.string()) })),
  /** Part of a writing canvas, drawn without a frame or label: the heading, the lead paragraph under it, or the body. */
  canvas: z.optional(z.enum(['heading', 'lead', 'body'])),
  section_heading: z.optional(z.string()),
  choices_by_field: z.optional(z.object({ field: z.string(), values: z.record(z.string(), z.array(z.string())) })),
  add_choice: z.optional(z.object({ path: z.string().check(z.startsWith('/api/')), label: z.string(), name_label: z.string(), response_key: z.string(), max_length: z.int() })),
  selected_limits: z.optional(z.object({ field: z.string(), choices: z.optional(z.array(z.string())), values: z.record(z.string(), z.number()), call_to_action: z.optional(z.object({ label: z.string(), url: z.string() })) })),
  /** On a tags field picked from grouped choices: the first of the pills that narrow the list to one group. `empty_label` is what a search with no match says. */
  all_label: z.optional(z.string()),
  /** A list chosen all at once: the one control says `all` until everything is chosen, then `none`. */
  select_every: z.optional(z.object({ all: z.string(), none: z.string() })),
  slug_preview: z.optional(z.object({ prefix: z.string(), unchanged: z.string() })),
  /** The website address a business name gets, read-only under it: a website's own, or the one `path` answers with while the name is typed. */
  website_address: z.optional(z.union([z.object({ address: z.string() }), z.object({ path: z.string().check(z.startsWith('/api/')), suffix: z.string() })])),
  video_url: z.optional(z.literal(true)),
  initial_group: z.optional(z.string().check(z.minLength(1))),
  choice_style: z.optional(z.enum(['person', 'chips'])),
  hide_label: z.optional(z.literal(true)),
  rows: z.optional(z.int().check(z.positive())),
  character_count: z.optional(z.object({ label: z.string(), locale: z.string() })),
  /** A plain-text field with variables: each `value` token is shown as a chip named `label` and stored as the token. `add_label` opens the list to add one from. `unavailable` is said when its editor cannot open. */
  insertions: z.optional(z.object({ groups: z.array(z.object({ label: z.string(), choices: z.array(z.object({ label: z.string(), value: z.string(), note: z.optional(z.string()) })).check(z.minLength(1)) })).check(z.minLength(1)), add_label: z.string(), help: z.string(), done_label: z.string(), cancel_label: z.string(), close_label: z.string(), unavailable: z.string() })),
  inline_toggle: z.optional(z.literal(true)),
  percent_card: z.optional(z.object({ field: z.string() })),
  selection_group: z.optional(z.object({ id: z.string(), max: z.int().check(z.positive()), icon: z.string() })),
  /** The field's name as a screen reader says it, the label with its unit in the reader's language. Sent for a field with a `suffix`. */
  accessible_label: z.optional(z.string()),
  /** A date-and-time field's day when only its time is picked: the key of the form's date field. */
  date_from: z.optional(z.string()),
  /** Suggest an end from the form's date, starting time and selected place's zone until the reader enters their own end. */
  suggested_end: z.optional(z.object({ start_time_field: z.string(), duration_minutes: z.int().check(z.positive()) })),
  /** A date field that ends what another begins: its earliest day is `days` after that field's date, and its calendar opens there while it has no date of its own. A checkout is a night after check-in; a closure's last day is not before its first. */
  not_before: z.optional(z.object({ field: z.string(), days: z.int().check(z.nonnegative()) })),
  /** A date field's today: the day it is where its dates are, by the server's clock. Its calendar opens on that month and rings that day. */
  today: z.optional(z.string()),
  /** What follows another field's choice, by the value chosen there: its label, note, today, time zone and related record. */
  per_choice: z.optional(z.object({ field: z.string(), values: z.record(z.string(), z.object({ label: z.optional(z.string()), note: z.optional(z.string()), today: z.optional(z.string()),
    timezone: z.optional(z.string()), link: z.optional(z.object({ label: z.string(), to: z.string().check(z.startsWith('/dashboard/')) })),
  })) })),
  display_value: z.optional(z.string()), empty_label: z.optional(z.string()), badge: z.optional(catalogBadgeSchema),
  /** The example each choice stands for, drawn once it is chosen. */
  choice_preview: z.optional(z.object({
    previews: z.record(z.string(), z.union([z.object({ image: z.string(), caption: z.string() }), z.object({ document: z.string().check(z.startsWith('/api/')), caption: z.string() })])),
  })),
  /** An options field's value is the body the product save takes: its options, the variants they multiply into and the stock counts changed, one request. */
  goods_options: z.optional(z.object({
    currency: z.string(), minor_digits: z.int().check(z.gte(0)).check(z.lte(4)),
    locations: z.array(z.object({ id: z.string(), title: z.string() })),
    photos: z.array(z.object({ id: z.string(), label: z.string(), url: z.nullable(z.string()) })),
    options: z.array(z.object({ name: z.string(), values: z.array(z.string()), swatches: z.optional(z.record(z.string(), z.array(z.string()))) })),
    variants: z.array(z.object({ id: z.string(), option_values: z.array(z.string()), name: z.string(), price_id: z.nullable(z.string()), price: z.string(), sku: z.string(),
      media_asset_id: z.nullable(z.string()), inventory_tracked: z.boolean(), inventory_policy: z.enum(['deny', 'continue']) })),
    levels: z.array(z.object({ variant_id: z.string(), location_id: z.string(), available: z.number() })),
    labels: z.record(z.string(), z.string()),
  })),
  /** An upload field's value is the asset id the upload answers with: a photo or a PDF chosen on the device and posted to `path` as `field`. */
  library_video_label: z.optional(z.string()),
  upload: z.optional(z.object({ path: z.string().check(z.startsWith('/api/')), field: z.enum(['image', 'file']), accept: z.enum(['image', 'pdf']), ...uploadLimit,
    choose_label: z.string(), replace_label: z.string(), remove_label: z.string(), file_name: z.optional(z.string()),
    /** The words of a photos field: moving a photo earlier, and the two ways choosing a file fails. */
    move_earlier_label: z.optional(z.string()), unavailable_label: z.optional(z.string()), unverified_label: z.optional(z.string()),
    /** The first photo's mark, and what moving the second earlier does: it becomes the cover. */
    cover_label: z.optional(z.string()), make_cover_label: z.optional(z.string()),
    /** Where the device drops files, the words of the drop area and of its chooser button, and of a dropped file that is not a readable photo. */
    inline_library: z.optional(z.literal(true)),
    /** Drawn as one large photo tile with its drop area, as a listing's photo leaves; other image uploads keep their compact control. */
    tile: z.optional(z.literal(true)), drop_label: z.optional(z.string()), browse_label: z.optional(z.string()), unreadable_label: z.optional(z.string()), limit_label: z.optional(z.string()) })),
  /** Gallery tools belonging to an ordered media field. Category changes save on the asset, independently of its placement. */
  gallery: z.optional(z.object({
    asset_path: z.string().check(z.startsWith('/api/')),
    categories: z.array(z.object({ value: z.string(), label: z.string(), writable: z.boolean() })),
    asset_categories: z.record(z.string(), z.string()), video_ids: z.optional(z.array(z.string())), video_label: z.optional(z.string()), video_unavailable: z.optional(z.string()), default_category: z.string(), empty_illustration: z.string(),
    video: z.optional(z.object({ label: z.string(), ...uploadLimit, poster_bytes: z.int().check(z.positive()), poster_too_large_label: z.string().check(z.minLength(1)) })),
    labels: z.object({ category: z.string(), all: z.string(), select: z.string(), done: z.string(), remove: z.string(),
      empty: z.string(), no_matches: z.string(), category_failed: z.string(), cancel: z.string(), save: z.string() }),
  })),
  /** A palette's value is its JSON: six roles in a light and a dark mode, each a #RRGGBB color. */
  palette: z.optional(z.object({
    roles: z.array(z.object({ role: z.string(), label: z.string(), rule: z.string() })), modes: z.array(z.string()),
    /** Each mode's name in the reader's language, over its preview card and beside its colours. */
    mode_labels: z.record(z.string(), z.string()),
    starters: z.array(z.object({ id: z.string(), label: z.string(), palette: z.record(z.string(), z.record(z.string(), z.string())) })),
    labels: z.object({ starters: z.string(), starters_hint: z.string(), colors: z.string(), role: z.string(), use_starter: z.string(), color: z.string(), below: z.string(), note: z.string() }),
    preview: z.object({ label: z.string(), heading: z.string(), detail: z.nullable(z.string()), action: z.string() }),
    reset: z.optional(z.object({ label: z.string(), path: z.string() })),
  })),
  /**
   * A repeating record's value is a JSON array of rows, each an object of the typed text of its columns (and the row's `id`, kept so a save names the record it edits).
   * On save a `choice` column is one of its `choices` values, a `money` column is minor units, a `scaled` one is the text times `scale` rounded to a whole number, an `integer` one a number, a `time` one an HH:MM clock time,
   * a `date` one a YYYY-MM-DD day picked from a calendar opening on the field's `today`, and a `flag` one a switch sent as 1 or 0; an empty optional column is null and a row with every column empty is dropped.
   * A column `not_before` another column of its row cannot hold an earlier value, as an end date never precedes its start.
   */
  records: z.optional(z.object({
    columns: z.array(z.object({ key: z.string(), label: z.string(), hint: z.optional(z.string()), kind: z.enum(['text', 'choice', 'time', 'date', 'flag', 'money', 'scaled', 'integer']), not_before: z.optional(z.string()), minor_digits: z.optional(z.int().check(z.gte(0)).check(z.lte(4))),
      choices: z.optional(z.array(z.object({ value: z.string(), label: z.string(), description: z.optional(z.string()) }))),
      scale: z.optional(z.int().check(z.positive())), suffix: z.optional(z.string()), optional: z.optional(z.boolean()) })).check(z.minLength(1)),
    /** Each row's legend and its remove control, with `{value_1}` the row's number. */
    item_label: z.string(), remove_label: z.string(), add_label: z.string(),
    /** Present when the order matters: each row can move up or down, with `{value_1}` the row's number. */
    move_up_label: z.optional(z.string()), move_down_label: z.optional(z.string()),
    /** Each row is sent as the array of its columns' values in order, not as an object. */
    as_arrays: z.optional(z.boolean()), min_rows: z.optional(z.int().check(z.positive())),
  })),
  /** A site's navigation: its stored JSON (empty while automatic), the pages a link can name and every word the editor shows. */
  navigation: z.optional(z.object({
    pages: z.array(z.object({ id: z.string(), title: z.string(), path: z.string() })),
    limits: z.object({ header: z.number(), children: z.number(), columns: z.number(), links: z.number() }),
    labels: z.record(z.string(), z.string()),
  })),
  /** Markdown with optional section destinations at top-level boundaries. */
  rich_text: z.optional(z.object({
    labels: richTextLabelsSchema,
    section_choices: z.optional(z.array(z.object({ value: z.enum(SPLIT_BLOCK_TYPES), label: z.string(), to: z.string() }))),
  })),
  /** An article written in place: its value is its blocks as JSON (shared/article-blocks.ts), drawn as they read under the title held by `title_field`. */
  article_blocks: z.optional(z.object({
    title_field: z.string(), title_label: z.string(), title_placeholder: z.string(),
    /** The name of each kind of block, and the kinds the writer can add, under their headings. */
    block_labels: z.record(z.string(), z.string()),
    insert_groups: z.array(z.object({ label: z.string(), inserts: z.array(z.object({ value: z.enum(ARTICLE_INSERTS), label: z.string(), icon: z.string() })) })),
    subscribe_fields: z.array(z.object({ key: z.string(), label: z.string() })),
    rich_text: richTextLabelsSchema, placeholder: z.string(), today: z.string(), transcript_label: z.string(),
    labels: z.object({ add_block: z.string(), close: z.string(), turn_into: z.string(), more: z.string(), move_up: z.string(), move_down: z.string(), photo: z.string(), photo_detail: z.string(), upload: z.string(), media_library: z.string(), remove_image: z.string(), photo_not_ready: z.string(), caption: z.string(), remove_block: z.string(), duplicate: z.string(),
      paste_video: z.string(), video_link: z.string(), video_title: z.string(), upload_date: z.string(), upload_date_notice: z.string(), duration: z.string(), incomplete_video: z.string(),
      faq_title: z.string(), faq_detail: z.string(), step_name: z.string(), step_text: z.string(), step_text_label: z.string(), remove_step: z.string(), add_step: z.string(),
      callout_title: z.string(), callout_body: z.string(), cta_title: z.string(), cta_detail: z.string(), button_text: z.string(), button_link: z.string(), transcript_name: z.string(), transcript_text: z.string(),
      /** What keeps a block from being saved, said at the block. */
      missing_image: z.string(), missing_callout: z.string(), missing_transcript: z.string(), missing_heading: z.string(), missing_step: z.string(), invalid_duration: z.string(), invalid_link: z.string(), missing_link: z.string(), refused_section: z.string() }),
  })),
  /** A field the form shows but does not send: the map of a step that only previews the pin. */
  display_only: z.optional(z.literal(true)),
  /** A money field that may be negative: a refund recorded on a stay. */
  signed: z.optional(z.literal(true)),
  /** An optional field left empty is left out of the request, where an empty value would be refused. */
  omit_empty: z.optional(z.literal(true)),
  /** Keys that change to empty when this field's text changes by the reader: an edited address no longer places its pin. */
  clears: z.optional(z.array(z.string())),
  /** Said under the field once the reader's change has emptied `clears`: what saving without them does, and how to set them again. */
  clears_note: z.optional(z.string()),
  /** A photos field's value is its asset ids in order, up to `max_items`, each posted through `upload`; `display_urls` shows the saved ones. */
  display_urls: z.optional(z.record(z.string(), z.string())),
  /** A photos field that sends each asset as an object: `key` holds the asset id, `first` merges beside the first photo and `rest` beside the others (a post's cover, then its gallery). */
  /** Each chosen photo is sent as an object of `key` (its asset) and these members. With `into` they are appended to the array at that path of the request body instead of replacing the field's own key, so several photo fields can fill one list. */
  entry: z.optional(z.object({ key: z.string(), first: z.record(z.string(), z.string()), rest: z.record(z.string(), z.string()), into: z.optional(z.string()) })),
  /** A pin's value is `{latitude, longitude}` JSON, sent under `target` (at the top of the body when `target` is empty). The reader moves the map under a fixed marker; `approximate_when` shows an area in place of the marker. */
  pin: z.optional(z.object({ address_keys: z.optional(z.array(z.string())), instruction: z.optional(z.string()), target: z.string(), interactive: z.boolean(), source: z.optional(z.string()), center_key: z.optional(z.string()), town: z.optional(z.object({ city: z.string(), region: z.string(), country: z.string() })), confirm_label: z.optional(z.string()), city_key: z.optional(z.string()), region_key: z.optional(z.string()), country_key: z.optional(z.string()),
    approximate_when: z.optional(z.object({ field: z.string(), value: z.string() })),
    style_url: z.url(), move_label: z.string(), loading_label: z.string(), failed_label: z.string(), lookup_failed_label: z.string() })),
  /** A place search fills the address fields it names from the place the reader chooses. */
  place: z.optional(z.object({ autocomplete_path: z.string().check(z.startsWith('/api/')), details_path: z.string().check(z.startsWith('/api/')), /** `address` searches street addresses; left out, the search finds businesses. */
    /** Finds the address where the reader is. */
    current_location: z.optional(z.object({ label: z.string(), denied: z.string(), failed: z.string() })),
    purpose: z.optional(z.literal('address')), targets: z.partialRecord(z.enum(['country', 'address', 'address_line_2', 'city', 'state', 'zip_code', 'sublocality', 'language_code', 'timezone', 'place_id', 'pin', 'latitude', 'longitude']), z.string()),
    /** The last suggestion: it opens the fields the search fills, to type the address in. */
    manual_label: z.optional(z.string()),
    /** The fields kept back until a result is chosen, the address is entered manually or one of them holds a value. */
    fields: z.optional(z.array(z.string())),
    attribution: z.string(), no_address_label: z.string(), search_failed_label: z.string(), details_failed_label: z.string(), empty_label: z.string(), min_length: z.int().check(z.positive()) })),
  edit: z.optional(catalogFieldEditSchema), media_kind: z.optional(z.enum(['image', 'video', 'any', 'document'])),
}).check(z.refine(field => field.kind !== 'tags' || field.values !== undefined, { path: ['values'], message: 'Tag controls require saved values' })).check(z.refine(field => field.kind !== 'rich_text' || field.rich_text !== undefined, { path: ['rich_text'], message: 'A rich text field names its controls' })).check(z.refine(field => (field.kind !== 'date' && field.kind !== 'datetime' && !field.records?.columns.some(column => column.kind === 'date')) || field.today !== undefined, { path: ['today'], message: 'A date field names its today' })).check(z.refine(field => field.kind !== 'radio' || (Boolean(field.choices?.length) && !field.choices!.some(choice => choice.group)) || field.empty_label !== undefined, { path: ['empty_label'], message: 'A radio of grouped or no choices names its empty label' }))
export type CatalogField = z.infer<typeof catalogFieldSchema>

const calendarLink = { to: z.string(), document: dashboardDocumentReferenceSchema }
const dateGridSchema = z.object({
  title: z.string(), weekdays: z.array(z.string()).check(z.length(7)),
  /** The date the grid marks as today: the business's, or the reader's own on their account's calendar. */
  today: calendarDate,
  months: z.array(z.object({ ...calendarLink, key: z.string(), label: z.string(),
    days: z.array(z.object({ to: z.optional(z.string()), date: z.string(), label: z.string(), accessibility_label: z.string(),
      in_month: z.boolean(), entries: z.array(z.string()), cancelled_entry_indexes: z.optional(z.array(z.int().check(z.nonnegative()))),
      unavailable: z.optional(z.boolean()),
      booking_count: z.optional(z.object({ value: z.string(), noun: z.string() })) })),
  })),
})
/**
 * A year as twelve mini-months: each lists the days of its month with a night held (`booked`, by `heldNights`), with a timed booking or post
 * (`scheduled`), and unavailable, and a day opens at `day_to`'s address.
 */
const monthDay = z.int().check(z.gte(1)).check(z.lte(31))
const yearGridSchema = z.object({
  title: z.string(), locale: z.string(), weekdays: z.array(z.string()).check(z.length(7)),
  /** As the date grid's. */
  today: calendarDate,
  /** Each day's address, with YYYY-MM-DD for the day and YYYY-MM for its month. */
  day_to: z.string(), labels: z.object({ booked: z.string(), scheduled: z.string(), blocked: z.string() }),
  months: z.array(z.object({ ...calendarLink, key: z.string(), label: z.string(),
    booked: z.array(monthDay), scheduled: z.array(monthDay), unavailable: z.array(monthDay) })).check(z.length(12)),
})
const calendarFilterSchema = z.object({
  label: z.string(), value: z.string(),
  choices: z.array(z.object({ ...calendarLink, value: z.string(), label: z.string(), image: z.optional(z.nullable(z.string())) })),
})
const calendarDateChange = { path: z.string().check(z.startsWith('/api/dashboard/places/')), method: z.literal('PUT'), location_id: z.string(), label: z.string() }
const businessCalendarSchema = z.object({
  view: z.enum(['list', 'month', 'year', 'homes', 'places', 'availability']), month: z.string(), date: z.string(), timezone: z.string(), day: z.optional(z.string()),
  organization_id: z.string(), header: z.optional(z.object({
    period: z.string(), short_period: z.string(), locale: z.string(), filters_label: z.string(), close_label: z.string(),
    previous_year: z.string(), next_year: z.string(),
  })),
  location_hint: z.optional(z.string()), location_filter: z.optional(calendarFilterSchema), kind_filter: z.optional(calendarFilterSchema),
  assignee_filter: z.optional(calendarFilterSchema), clear_filters: z.optional(z.object({ ...calendarLink, label: z.string() })),
  date_picker: z.optional(z.object({ ...calendarLink, label: z.string(), value: z.string(), input_key: z.literal('month'), path_parameter: z.literal('path') })),
  search: z.optional(z.object({ ...calendarLink, label: z.string(), empty_label: z.string(), value: z.string(), input_key: z.literal('q'), path_parameter: z.literal('path') })),
  operation: z.optional(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inventory'), mode: z.enum(['homes', 'places']), endpoint: z.string(), location_id: z.optional(z.string()),
      /** The homes grid's scope and first dates, read with this document so the grid draws without a read of its own. */
      scope: z.optional(homeCalendarScopeSchema),
      labels: z.optional(z.object({ blocked: z.string(), available: z.string() })),
      /** The places grid: its words, the routes that move its window and the form that edits a selection of days. */
      places: z.optional(z.object({
        labels: z.object({ previous: z.string(), next: z.string(), previous_month: z.string(), next_month: z.string(), today: z.string(), blocked: z.string(), closed: z.string(), free: z.string(),
          booked: z.string(), edit: z.string(), cancel: z.string(), loading: z.string(), empty: z.string(), empty_image: z.string(), retry: z.string(), load_error: z.string(), grid: z.string(),
          /** A selection's words: "{value_1} selected" rows, and its length in days. */
          selected: z.string(), one_day: z.string(), days: z.string() }),
        /** The reader's language, for the grid's dates. */
        locale: z.string(),
        step: z.object({ previous: z.string(), next: z.string(), previous_month: z.string(), next_month: z.string(), today: z.string() }),
        edit_to: z.string(), presentation: calendarPresentationSchema,
      })) }),
  ])),
  availability: z.optional(z.object({ title: z.string(), detail: z.string(), status: z.enum(['available', 'blocked']),
    action: z.optional(z.discriminatedUnion('kind', [
      z.object({ ...calendarLink, kind: z.literal('route'), label: z.string() }),
      z.object({ ...calendarDateChange, kind: z.literal('submit'), body: z.object({ from: z.string(), to: z.string(), closed: z.boolean(), updated_at: z.string() }) }),
    ])),
  })),
  selection: z.optional(z.object({ ...calendarDateChange, updated_at: z.string(),
    /** The reader's language, for the chosen days; `block` and `open` name the action before days are chosen, `block_days` and `open_days` after, with the count as {value_1}. */
    locale: z.string(),
    labels: z.object({ cancel: z.string(), block: z.string(), open: z.string(), block_days: z.string(), open_days: z.string(), selected: z.string(), one_day: z.string(), days: z.string(),
      choose_start: z.string(), start_hint: z.string(), choose_end: z.string(), selected_days: z.string() }),
  })),
})
export type BusinessCalendarScreen = z.infer<typeof businessCalendarSchema>

/**
 * A conversation: its first page as the messages route answers it, the wording the thread shows, and where it reads again.
 * The renderer owns the transcript, the composer and the sheet; a refresh reads `api_path` again.
 */
const threadSchema = z.object({
  photo_upload: z.object(photoUploadLimit),
  /** The conversation's own address, under the mailbox it was opened from. */
  conversation_id: z.string(), path: z.string().check(z.startsWith('/dashboard/')), api_path: z.string().check(z.startsWith('/api/messages/')), personal: z.boolean(), org_slug: z.nullable(z.string()), viewer_user_id: z.string(),
  /** What the business calls the people it serves: invitations and reports name them. */
  party: z.enum(['clients', 'guests']), party_label: z.string(), locale: z.string(),
  labels: z.record(z.string(), z.string()), scheduled_to: z.optional(z.string()), quick_replies_to: z.optional(z.string()), reservation_to: z.optional(z.string()),
  page: z.custom<ConversationPage>(value => typeof value === 'object' && value !== null && 'conversation' in value && 'entries' in value),
})
export type ThreadScreen = z.infer<typeof threadSchema>

const fieldRulesSchema = z.array(z.object({ field: z.string(), values: z.array(z.string()).check(z.minLength(1)) }))
/**
 * What a form in steps holds, one row an answer: its value, and Edit, which returns to a step or opens a sheet of the answer's fields, applied together.
 * The value is a field's text, a list's `count` or its chosen names (`empty` when none is), or a sentence made of fields. While `fixed` holds, the
 * answer follows from another: it says that value and has no Edit.
 */
const catalogReviewSchema = z.object({
  edit_label: z.string(), apply_label: z.string(), cancel_label: z.string(), close_label: z.string(),
  rows: z.array(z.object({
    id: z.string(), label: z.string(),
    step: z.optional(z.string()),
    sheet: z.optional(z.object({ title: z.string(), note: z.optional(z.string()), fields: z.array(z.string()).check(z.minLength(1)) })),
    value: z.object({ field: z.optional(z.string()), count: z.optional(z.string()), empty: z.optional(z.string()),
      sentence: z.optional(z.object({ fields: z.array(z.string()), template: z.string(), locale: z.string(),
        templates: z.array(z.object({ field: z.string(), values: z.array(z.string()), template: z.string() })) })) }),
    fixed: z.optional(z.object({ when: fieldRulesSchema, value: z.string() })),
  })),
})

const catalogStepSchema = z.object({
  id: z.string(), title: z.string(), progress: z.string(), detail: z.optional(z.string()), back_label: z.optional(z.string()), next_label: z.optional(z.string()), fields: z.array(z.string()),
  introduction: z.optional(z.object({ title: z.string(), detail: z.string(), image: z.string(), progress: z.optional(z.object({ label: z.string(), position: z.int().check(z.gte(0)), total: z.int().check(z.positive()), segmented: z.optional(z.boolean()) })) })),
  controls: z.optional(z.array(catalogFieldSchema)),
  base: z.optional(formBodySchema),
  instructions: z.optional(z.array(z.string())),
  rows: z.optional(z.array(catalogRowSchema)),
  review: z.optional(catalogReviewSchema), footer_action: z.optional(catalogRowSchema),
  finish: z.optional(z.object({ label: z.string(), when: fieldRulesSchema.check(z.minLength(1)) })),
  apply: z.optional(z.object({ response_key: z.string(), field: z.string() })),
})
/** The ordered steps and their display text, used in the first document and when an answer changes the rest of the plan. */
export const catalogStepsSchema = z.array(catalogStepSchema).check(z.minLength(1))

const catalogScreenSchema = z.object({
  /** The screen's own first row draws its title, so the pane's header holds only its controls. */
  title_in_body: z.optional(z.literal(true)),
  compact_sheet: z.optional(z.literal(true)),
  /** Below the pane width the sheet is as tall as what it holds, up to most of the screen, as Airbnb's sheet for one short decision. */
  fit_sheet: z.optional(z.literal(true)), /** Where a compact sheet's title leads: a selection's dates open the form that changes them. */ title_to: z.optional(z.string()),
  date_grid: z.optional(dateGridSchema), year_grid: z.optional(yearGridSchema), business_calendar: z.optional(businessCalendarSchema), thread: z.optional(threadSchema),
  title: z.string(), availability_context: z.optional(z.object({
    organization_id: z.string(), member_id: z.string(), can_manage: z.boolean(), calendar_sync: z.boolean(),
    scheduling: z.nullable(memberSchedulingSettingsSchema),
  })), schedule_control: z.optional(z.object({
    kind: z.enum(['timezone', 'weekly', 'time_off', 'name', 'photo', 'bio', 'published', 'profile', 'google_calendar']),
    lead: z.optional(z.string()), labels: z.catchall(z.object({
      retry: z.string().check(z.minLength(1)), load_saved: z.string().check(z.minLength(1)),
      different_account: z.string().check(z.minLength(1)), not_set: z.string().check(z.minLength(1)), timezone_required: z.string().check(z.minLength(1)),
    }), z.string()),
    save_label: z.string(), cancel_label: z.string(), scheduling_path: z.string(),
    calendar_path: z.optional(z.string()), authorization_path: z.optional(z.string()), billing_to: z.optional(z.string()),
    /** A photo control offers the signed-in account’s photo or a workspace image to upload or pick from the library. */
    account_photo: z.optional(z.literal(true)), media_upload: z.optional(z.object({ path: z.string().check(z.endsWith('/media/upload')), ...uploadLimit })),
    default_start: z.optional(z.string()), default_end: z.optional(z.string()),
    /** Today where the member's schedule is, by the server's clock: time off's calendar opens on it. Present once the schedule has a time zone. */
    today: z.optional(z.string()),
    weekday: z.optional(z.int().check(z.gte(0)).check(z.lte(6))), max_length: z.optional(z.number().check(z.positive())),
    /** The account's name: a profile's name field shows it until a public name is saved, as the profile card does. */
    account_name: z.optional(z.string()),
    options: z.optional(z.array(z.object({ value: z.string(), label: z.string() }))),
  })), /** A preview in a full-screen frame: a signed website, or rows of private content or choices from its document. */
  preview: z.optional(z.object({ url: z.nullable(z.string()), title: z.string(), share: z.optional(z.object({ url: z.url(), label: z.string(), copied: z.string() })), error: z.optional(z.string()), rows: z.optional(z.array(catalogRowSchema)),
    labels: z.object({ close: z.string(), desktop: z.string(), mobile: z.string(), device: z.string(), choose_device: z.string() }) })),
  destination: z.optional(z.object({ view: z.string(), query: z.record(z.string(), z.string()) })),
  toolbar: z.optional(z.array(catalogRowSchema)),
  intro: z.optional(z.object({ title: z.optional(z.string()), icon: z.optional(z.string()), heading: z.optional(z.string()), rows_label: z.optional(z.string()), rows: z.array(catalogRowSchema) })),
  /** A picture centred above the rows, as Airbnb's house over Listing status. */
  artwork: z.optional(z.string()),
  /** The picture fills a tinted panel across the top, and the screen's title in large type and its lead follow it in place of the header's. */
  artwork_style: z.optional(z.literal('panel')),
  /** Photos shown across the top, one to a page. */
  /** The photos the screen opens with, one to a page, with what its previous and next buttons are called. */
  gallery: z.optional(z.object({ image_ratio: z.optional(z.number().check(z.positive())), label: z.string(), urls: z.array(z.string()), preview_urls: z.optional(z.array(z.nullable(z.string()))), previous_label: z.string(), next_label: z.string() })),
  /** What a reservation's travel itinerary prints; shown by a row whose action is `print_itinerary`. */
  itinerary: z.optional(catalogItinerarySchema),
  card_layout: z.optional(z.object({ image_ratio: z.number().check(z.positive()), missing_image_label: z.string() })),
  card_page: z.optional(z.object({
    next: z.nullable(z.string().check(z.startsWith('/api/dashboard/catalog?'))),
    first: z.string().check(z.startsWith('/api/dashboard/catalog?')),
    failed_label: z.string(), retry_label: z.string(), loading_label: z.string(),
    counts: z.optional(z.record(z.string(), z.int().check(z.gte(0)))),
  })),
  /** `close_label`: the box is shut until the header's Search opens it at `?search=1`, and this names the control that shuts it again. */
  search: z.optional(z.object({ label: z.string(), empty_label: z.string(), close_label: z.optional(z.string()) })),
  /** The search palette opened over the dashboard: the business's records read from `results_path`, then this document's rows, filtered by what is typed. */
  palette: z.optional(z.object({ title: z.string(), placeholder: z.string(), results_path: z.optional(z.string()), /** Other documents whose rows the palette also searches: the screens this Menu opens. */ documents: z.optional(z.array(z.string().check(z.startsWith('/api/')))), empty_label: z.string(), failure_label: z.string(), close_label: z.string(), groups: z.record(z.string(), z.string()), fallback_group: z.string() })),
  rows: z.array(catalogRowSchema), cards: z.optional(z.array(catalogRowSchema)), fields: z.array(catalogFieldSchema),
  /** The pane header's actions, last the primary: a picture alone is a round button (its `menu` opens choices), a label alone a text button. */
  /** Kept at the pane's foot: beside a form's Save, a quiet step; on a list, its one filled action with the row's `lines` at the start, as a total and its export. */
  footer_action: z.optional(catalogRowSchema),
  /** The screen's one step, filled and full width, kept at the foot while the screen scrolls: it opens `to` or runs `action`, its `summary` the small print over it. */
  pinned_action: z.optional(catalogRowSchema),
  header_actions: z.optional(z.array(catalogRowSchema)), insights: z.optional(z.nullable(insightsIndexSchema)),
  permissions: z.optional(z.object({ payments: z.boolean(), billing: z.boolean(), team: z.boolean(), invite: z.boolean() })),
  footer_links: z.optional(z.array(z.object({ label: z.string(), to: z.string() }))),
  link_cards_before_fields: z.optional(z.literal(true)),
  link_cards: z.optional(z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), labelled: z.optional(z.literal(true)), copy_only: z.optional(z.literal(true)), open_label: z.string(),
    copy_label: z.string(), copied_label: z.string(), copy_error: z.string() }))),
  install_prompt: z.optional(z.object({ label: z.string(), detail: z.string(), button_label: z.string(), image: z.string(), image_size: z.number().check(z.positive()) })),
  edit_label: z.optional(z.string()), done_label: z.optional(z.string()), primary_action: z.optional(catalogRowSchema),
  /** The one action floating over the bottom of the pane, as an editor's View. */
  floating_action: z.optional(catalogRowSchema),
  /**
   * Picking several rows at once while the URL carries `select=1`, as Vue's Manage photos: the words of the screen that takes over, and what each action does
   * to the picked rows. An action sends them in one request under `key`, each as its entry in `items` or as its id; one with `choices` first asks which.
   */
  bulk_edit: z.optional(z.object({ title: z.string(), close_label: z.string(), deselect_label: z.string(), count_label: z.string(), select_label: z.string(),
    actions: z.array(z.object({ id: z.string(), label: z.string(), icon: z.string(), tone: z.optional(z.literal('error')),
      path: z.string().check(z.startsWith('/api/')), method: z.enum(['POST', 'PUT', 'DELETE']), key: z.string(), items: z.optional(z.record(z.string(), z.unknown())),
      choices: z.optional(z.array(z.object({ value: z.string(), label: z.string(), image: z.optional(z.nullable(z.string())), body: z.record(z.string(), z.unknown()) }))),
      save_label: z.optional(z.string()), cancel_label: z.optional(z.string()), confirm: z.optional(confirmationSchema) })) })),
  groups: z.optional(z.array(z.object({
    id: z.string(), label: z.string(), pinned: z.optional(z.boolean()), phone_footer: z.optional(z.literal(true)),
    /** Its rows stand over the form: what a save there added is on screen beside the word that it was. */
    before_fields: z.optional(z.literal(true)),
    /** The picture over a group’s empty label when it has no rows. */
    empty_illustration: z.optional(z.string()),
    /** Where the heading leads, as a calendar list's day opens that day. */
    to: z.optional(z.string()),
    /** Groups in a row with the same `card` share one raised card. */
    card: z.optional(z.string()),
    /** The line under the heading, as the month a list is for. */
    summary: z.optional(z.string()),
    /** Said under the heading while the group has no rows; a group without it is left out. */
    empty_label: z.optional(z.string()),
    list: z.optional(z.object({ empty_title: z.string(), empty_illustration: z.string(), edit_label: z.string(), done_label: z.string(),
      add_id: z.optional(z.string()), order_id: z.optional(z.string()), remove_id: z.optional(z.string()), move_id: z.optional(z.string()),
    })),
  }))),
  filters: z.optional(z.array(z.object({ value: z.string(), label: z.string(), icon: z.optional(z.string()), to: z.optional(z.string()), document: z.optional(dashboardDocumentReferenceSchema) }))),
  filter_menus: z.optional(z.array(z.object({
    id: z.string(), label: z.string(), value: z.string(), choices: z.array(z.object({ value: z.string(), label: z.string(), to: z.string() })),
  }))),
  /** A search icon before `filter_menus` that opens a search box over them; its words are sent as `q` to `to`, the screen with its other filters. */
  filter_search: z.optional(z.object({ label: z.string(), close_label: z.string(), value: z.string(), to: z.string() })),
  /** Heading over the rows flagged `optional_detail`, the details not added yet. */
  add_detail_label: z.optional(z.string()),
  filter_label: z.optional(z.string()), active_filter: z.optional(z.string()), /** Cards: raised editor cards. Grid: the rows with a picture as square tiles, the rest as rows below them. */
  /** `values`: a record's settings, each its name in grey and its value in bold at the row's end, opening its editor. */
  /** `tiles`: the first row a card beside the others stacked, and over them below the tablet width, as Airbnb's selected nights. */
  row_style: z.optional(z.enum(['cards', 'grid', 'tiles', 'values'])), filter_style: z.optional(z.literal('segmented')),
  revision: z.optional(z.string()), save_in_header: z.optional(z.literal(true)),
  /** A single-value editor that closes with its X, as Airbnb's: no Cancel, and its Save spans the footer. */
  save_full_width: z.optional(z.literal(true)), save_label: z.optional(z.string()), cancel_label: z.optional(z.string()), close_on_save: z.optional(z.boolean()),
  /** The save moves money or removes something for good, so its button is Vue's error colour, as Approve refund. */
  save_destructive: z.optional(z.literal(true)),
  /** Shown after a save the connected Airbnb listing does not receive: the owner makes the same change there. */
  /** Airbnb didn't take a saved change: `body` names the `fields` as `{value_1}`; `assistants` open their `chat` with `prompt`, its `{value_2}` the save's fields, to update it in the reader's browser, `extension` is
   * hidden once one is detected, phones get `desktop_only`, and `diy_label` opens the field's Airbnb page beside `help_label`'s article. */
  airbnb_notice: z.optional(z.object({ locale: z.string(), title: z.string(), body: z.string(), locked: z.string(), fields: z.record(z.enum(AIRBNB_LISTING_ONLY_FIELD_KEYS), z.string()),
    date_cancellation_policy_label: z.optional(z.string()), date_cancellation_policy_prompt: z.optional(z.string()),
    prompt: z.string(), review: z.string(), assistants: z.array(z.object({ label: z.string(), chat: z.string() })), extension: z.object({ text: z.string(), links: z.array(z.object({ label: z.string(), url: z.string() })) }),
    desktop_only: z.string(), diy_label: z.string(), help_label: z.string(), done_label: z.string() })),
  /** A form in steps: each step shows the named fields. With the commit's `step_key` it is sent before the next opens; without one the last step sends them all. `apply` copies a response value into an empty field. */
  steps: z.optional(catalogStepsSchema),
  /** From the pane width the first step stands beside the last, its review, and one Save sends them. */
  steps_beside: z.optional(z.literal(true)),
  setup_step: z.optional(z.extend(catalogStepSchema, { position: z.int().check(z.positive()), total: z.int().check(z.positive()) })),
  setup_progress_label: z.optional(z.string()),
  active_step: z.optional(z.string()),
  /** Retains the guided form's header and dismissal presentation for installed clients. */
  back_step_label: z.optional(z.string()),
  /** A screen with nothing to show opens this dashboard path in its place. */
  redirect_to: z.optional(z.string().check(z.startsWith('/dashboard/'))),
  /** When guests are given what the form holds, said just above its Save. */
  sharing_note: z.optional(z.string()),
  lead: z.optional(z.string()), back_to: z.optional(z.string()), back_label: z.optional(z.string()),
  /** Back is drawn as a labelled button among the screen's controls, and the header keeps the large title. */
  back_style: z.optional(z.literal('button')), desktop_cancel: z.optional(z.literal(true)),
  selection: z.optional(z.literal('single')), selection_label: z.optional(z.string()), device_control: z.optional(z.enum(['notifications', 'member_schedule'])),
  location_hours: z.optional(z.object({
    kind: z.enum(['timezone', 'weekly']), location_id: z.string(), updated_at: z.string(), path: z.string().check(z.startsWith('/api/dashboard/locations/')),
    timezone: z.string(), opening_hours: z.custom<OpeningHours>(value => {
      try { parseOpeningHours(value); return true } catch { return false }
    }), special_hours: z.custom<SpecialHours>(value => {
      try { parseSpecialHours(value); return true } catch { return false }
    }),
    weekday: z.optional(z.int().check(z.gte(0)).check(z.lte(6))), options: z.optional(z.array(z.object({ value: z.string(), label: z.string() }))),
    labels: z.record(z.string(), z.string()), default_start: z.optional(z.string()), default_end: z.optional(z.string()),
    second_start: z.optional(z.string()), second_end: z.optional(z.string()),
  })),
  organization_calendar: z.optional(z.object({
    api_path: z.string(), authorization_path: z.string(), scopes: z.array(z.string()), entitled: z.boolean(),
    labels: z.object({ retry: z.string(), connect: z.string(), disconnect: z.string(), disconnect_confirmation: z.string(), cancel: z.string(),
      locked: z.optional(z.string()), permission: z.optional(z.string()), connected: z.optional(z.string()), checking: z.string(), bookings: z.string(), disconnecting: z.string(), coverage: z.string(),
      conflict_detail: z.string(), bookings_detail: z.string(), failure: z.optional(z.string()) }), calendar_link: z.optional(z.string()),
    calendar: z.nullable(z.looseObject({ account_id: z.string(), calendar_id: z.string(), calendar_name: z.string(),
      created_at: z.string(), revision: z.string(), updated_at: z.string(),
      status: z.enum(['active', 'disabled', 'error']), last_error: z.nullable(z.string()) })),
    connected_through: z.nullable(z.object({ name: z.string(), email: z.string() })), cleanup_pending: z.boolean(), coverage: z.nullable(z.object({ members: z.number(), checking: z.number() })),
  })),
  /** Connect a location to the Google Maps place the host picks: predictions as they type, then the confirmed import. */
  place_search: z.optional(z.object({ organization_id: z.string(), location_id: z.string(), autocomplete_path: z.literal('/api/dashboard/google-places/autocomplete'),
    sync_path: z.literal('/api/integrations/google-places/sync'), label: z.string(), description: z.string(), connecting_label: z.string(), failure: z.string(), initial: z.string(), retry_label: z.optional(z.string()) })),
  /** The Airbnb sync checklist: connect an account, check the listings that sync, add what Airbnb left out, apply, and follow the background work. Data reads through `api_path`. */
  airbnb_sync: z.optional(z.object({ api_path: z.string().check(z.startsWith('/api/organizations/')), entitled: z.boolean(), can_manage: z.boolean(), products_to: z.string().check(z.startsWith('/dashboard/')),
    billing_to: z.optional(z.string()), quote_path: z.optional(z.string().check(z.startsWith('/api/organizations/'))), noun: z.string(), plural: z.string(), labels: z.record(z.string(), z.string()), members_path: z.optional(z.string()) })),
  notification_control: z.optional(notificationControlSchema),
  commit: z.optional(z.discriminatedUnion('kind', [
    /** The plan the form's `plan` choice names, bought through the host's Better Auth Stripe checkout. */
    z.object({ kind: z.literal('start_checkout'), return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))) }),
    z.object({ kind: z.literal('save_notification_preferences'), path: z.string(), method: z.literal('PATCH'), body: z.object({ category: z.string() }) }),
    /** The business settings operation `update_organization_settings` (MCP) shares: each field's key is a dotted path into its body, merged over `base`. */
    z.object({ kind: z.literal('save_organization_settings'), path: z.string().check(z.startsWith('/api/dashboard/settings?org=')), method: z.literal('PATCH'),
      base: z.optional(z.record(z.string(), z.unknown())), return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))),
      /** A saved name leaves social cards to regenerate; the form runs that refresh to its end. */
      social_cards: z.optional(z.object({ path: z.string().check(z.startsWith('/api/editor/organizations/')), label_failed: z.string(), retry_label: z.string(), updating_label: z.string(), done_label: z.string() })) }),
    /** A new record (a redirect) sent as one request: each field's key is a dotted path into its body; a chosen option's `body` merges beside the field. `return_to` may name the created record as `{id}`. */
    z.object({ kind: z.literal('submit_request'), success_key: z.optional(z.string()), section_insert: z.optional(z.object({ index: z.int(), revision: z.string(), rest: formBodySchema, failed: z.string() })), path: z.string().check(z.startsWith('/api/')), method: z.enum(['POST', 'PUT', 'PATCH']), base: z.optional(z.record(z.string(), z.unknown())), return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))), idempotency_key: z.optional(z.string()),
      /** The request committed its write before a subsequent step failed. */
      completion_failed_label: z.optional(z.string()),
      /** Other documents of the record this write changes, such as a booking paid by a refund outside its panes. */
      refresh_documents: z.optional(z.array(z.string().check(z.startsWith('/api/')))),
      /** Reload the document and its affected panes when this refusal changes the available action. */
      refresh_on_refusal: z.optional(z.array(z.string())),
      /** Pending photos sent with the form's text fields in the same POST. */
      photo_parts: z.optional(z.object({ field: z.string(), max_files: z.int().check(z.positive()), ...photoUploadLimit,
        add_label: z.string(), remove_label: z.string(), limit_label: z.string() })),
      /** The response key naming the dashboard path to open next, for a guide whose server names its next step. */
      return_key: z.optional(z.string()),
      /** The response key naming the organization this request created, which the host reports to its analytics. */
      created_organization_key: z.optional(z.string()),
      /** The response path (dotted) naming the record the request made, for `{id}` in `return_to` when the response is not shaped `{id}` or `{product: {id}}`. */
      id_key: z.optional(z.string()),
      /** A refusal with this `code` names the record an earlier send of this form made and its `updated_at`: what is written now is saved to it, at `path` with its `{id}`. */
      resume: z.optional(z.object({ code: z.string(), path: z.string().check(z.startsWith('/api/')) })),
      /** A form of steps: the step's id goes under this key, and the response's `next_key` names the step that follows. */
      step_key: z.optional(z.string()), next_key: z.optional(z.string()), steps_key: z.optional(z.string()), next_failed_label: z.optional(z.string()),
      /**
       * A refusal the reader may override: its `code`, the `detail` said with each line of the error's `items_key` list, and, for a reader allowed to, a button that sends the same answers with `base` added.
       * A line is the item's `label`; with `item_name` and `item_dates` it is that name and the two days it names, written as the reader's device writes a day.
       */
      override: z.optional(z.object({ code: z.string(), detail: z.string(), items_key: z.string(), item_name: z.optional(z.string()), item_dates: z.optional(z.tuple([z.string(), z.string()])),
        label: z.optional(z.string()), base: z.record(z.string(), z.unknown()) })),
      /** A second button that sends the same answers as a different action, such as saving a guide's progress and leaving it. */
      exit: z.optional(z.object({ label: z.string(), base: z.record(z.string(), z.unknown()),
        /** What the button reads while this field is still empty: leaving then saves nothing. */
        empty: z.optional(z.object({ field: z.string(), label: z.string(), defaults: z.optional(z.record(z.string(), z.unknown())) })) })) }),
    z.object({ kind: z.literal('save_catalog_fields'), resource: z.enum(['collection', 'product']),
      path: z.string().check(z.startsWith('/api/editor/organizations/')), method: z.enum(['POST', 'PATCH', 'PUT']),
      body: z.optional(z.record(z.string(), z.union([z.string(), z.null()]))), record_id: z.optional(z.string()),
      return_path_template: z.optional(z.string().check(z.startsWith('/dashboard/'))), return_document_template: z.optional(dashboardDocumentReferenceSchema),
    }),
  ])),
  /** The logo and the logo for dark backgrounds: each is a picked image with a shape and a focus point, saved through the one settings operation. */
  logo_edit: z.optional(z.object({
    organization_id: z.string(), path: z.string().check(z.startsWith('/api/dashboard/settings?org=')),
    upload: z.object({ path: z.string(), field: z.string(), ...uploadLimit }),
    logos: z.array(z.object({ slot: z.enum(['logo', 'logo_dark']), title: z.string(), hint: z.string(), picker_title: z.string(), asset_id: z.nullable(z.string()), preview_url: z.nullable(z.string()),
      presentation: z.object({ shape: z.enum(['original', 'square', 'circle']), focus: z.object({ x: z.number(), y: z.number() }) }) })),
    labels: z.record(z.string(), z.string()),
  })),
  localization: z.optional(z.object({
    organization_id: z.string(), resource_type: z.enum(['collection', 'product', 'organization', 'business_location', 'content_document', 'article_category']), resource_id: z.string(), resource_label: z.string(),
    fields: z.array(z.object({ key: z.string(), label: z.string(), source: z.nullable(z.union([z.string(), z.array(z.string())])), kind: z.optional(z.enum(['text', 'string-list'])), multiline: z.optional(z.boolean()), rows: z.optional(z.number()) })), settings_path: z.string(),
    /** Opened by a row of the list this document shows rather than by a button of its own. */
    row_trigger: z.optional(z.boolean()),
    /** The page's own title, summary and section text, translated as the page's variant for that language. */
    page: z.optional(z.boolean()),
    /** The editor's words, set once for every translatable record. */
    labels: z.optional(z.record(z.string(), z.string())), endpoint: z.optional(z.string()),
  })),
  /** The words of choosing a photo already in the library, shared by every photo field of the screen. */
  media_library: z.optional(z.object({ label: z.string(), empty: z.string(), failed: z.string(), close: z.string() })),
  /** The words under a required field left empty, shared by every field of the screen. */
  required_label: z.optional(z.string()),
  /** Displayed defaults are new input, so validation feedback starts after interaction. */
  creates_record: z.optional(z.boolean()),
  error_messages: z.optional(z.record(z.string(), z.string())),
  allow_unchanged: z.optional(z.boolean()),
  /** A document's own state, said over it: what it says while saving, once a save is refused or meets someone else's change, with changes to save, and saved. */
  save_status: z.optional(z.object({ saving: z.string(), failed: z.string(), conflict: z.string(), unsaved: z.string(), saved: z.string(),
    /** A save that met a change to something else on the record, which saving again keeps, and one the server refused. */
    changed: z.string(), refused: z.string(),
    /** Asked when someone else changed what is written here: `keep` saves it over theirs, `load` takes theirs. */
    conflict_detail: z.string(), keep: z.string(), load: z.string(),
    /** Asked before leaving what is not saved, beside the form's own save. */
    leave_title: z.string(), leave_detail: z.string(), discard: z.string() })),
  require_valid_save: z.optional(z.literal(true)),
  /** Why the form cannot be sent yet: its save waits, and this is said above it. */
  save_blocked: z.optional(z.string()),
  /**
   * The bar of a screen that is only writing, in place of its header: Back, what adds a block, undo and redo, the title with what it is, the form's save, the
   * preview, the settings and Publish. `path` is the writing's own; every screen under it reads the saved record, so it opens once what is written is saved, and a `to` that names `{id}` once it is made.
   */
  editor_bar: z.optional(z.object({
    path: z.string(), kind_label: z.string(), untitled_label: z.string(), insert_label: z.string(), undo_label: z.string(), redo_label: z.string(),
    settings: z.object({ label: z.string(), to: z.string() }), publish: z.optional(z.object({ label: z.string(), to: z.string() })), preview: z.optional(z.object({ label: z.string(), to: z.string() })),
  })),
  require_one_of: z.optional(z.array(z.string())),
  publish: z.optional(z.object({
    label: z.string(), path: z.string().check(z.startsWith('/api/')), id_key: z.string(), revision_key: z.string(),
    required_field: z.optional(z.string()),
    any_content: z.optional(z.array(z.string())),
    targets: z.optional(z.object({ field: z.string(), values: z.record(z.string(), z.record(z.string(), z.string())) })),
  })),
  /** Run once when the screen opens, as a plan chosen on the pricing page starts its checkout. */
  auto_action: z.optional(catalogScreenActionSchema),
  empty_group: z.optional(z.string()), empty_title: z.optional(z.string()), empty_illustration: z.optional(z.string()),
  /** Under the empty title, a line saying what to do and the button that does it, as Vue's "Add your first location". */
  empty_detail: z.optional(z.string()), empty_action: z.optional(z.object({ label: z.string(), to: z.string() })),
  presentation: z.optional(dashboardPresentationSchema), auto_open: z.optional(z.string()), create_open: z.optional(z.string()), read_ahead: dashboardReadAheadSchema,
  card_image_size: z.optional(z.number().check(z.positive())), image_size: z.optional(z.number().check(z.positive())), empty_image_size: z.optional(z.number().check(z.positive())),
  page_size: z.optional(z.int().check(z.positive())), more_label: z.optional(z.string()),
  issues: z.optional(z.array(z.object({ group: z.string(), title: z.string(), detail: z.string() }))),
  /**
   * Rows only a provider can answer, read after the screen paints from this one request: its rows replace the painted rows of the same id and the
   * rest join their groups, with the group labels it names. `loading_label` is said while it reads; a failure is said with its reason and read again when tapped.
   */
  refresh_interval_seconds: z.optional(z.int().check(z.positive())),
  rows_from: z.optional(z.object({ path: z.string().check(z.startsWith('/api/')), loading_label: z.string() })),
  /** Stored values read using the named endpoint. The field can use a response held by the host. */
  values_from: z.optional(z.object({ path: z.string().check(z.startsWith('/api/')), loading_label: z.string(), retry_label: z.string(), fields: z.array(z.string()).check(z.minLength(1)) })),
})
export type CatalogScreen = z.infer<typeof catalogScreenSchema>

/** The kinds whose typed value the form checks beyond its being filled in; each such field names what it says under itself when the check fails. */
export const CHECKED_KINDS = ['money', 'url', 'email', 'number', 'date', 'time', 'datetime', 'records', 'navigation', 'palette'] as const
export type CheckedKind = typeof CHECKED_KINDS[number]
export const isCheckedKind = (kind: string): kind is CheckedKind => (CHECKED_KINDS as readonly string[]).includes(kind)

/** A screen read by the dashboard, with its presentation. The server finishes it with the words each field shows when it cannot be saved, and refuses to send one without them. */
export const catalogScreenDocumentSchema = z.required(catalogScreenSchema, { presentation: true })

export type CatalogScreenDocument = z.infer<typeof catalogScreenDocumentSchema>

/** A product editor's document, or one of its fields', addressed by its business's slug at `locationId`'s scope. */
export function catalogProductDocument(slug: string, productId: string, locationId?: string | null, field?: string): DashboardDocumentLink['document'] {
  return { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, field ?? 'index', locationId) }
}

export const CATALOG_NON_PRODUCT_SEGMENTS = ['new', 'menu', 'first-menu', 'first-experience'] as const

export function catalogScreenPatterns(slug: string, includesProductEditor: boolean) {
  const root = `/dashboard/${encodeURIComponent(slug)}/products`
  const menu = root + '/menu'
  const section = menu + '/{collection_id}'
  const product = root + '/{product_id}'
  const pattern = (path_template: string) => ({ path_template, path_parameter: 'path', query_parameters: ['kind', 'location_id'],
    document: { kind: 'catalog_screen' as const, endpoint: '/api/dashboard/catalog' } })
  const sections = [menu, section, ...['name', 'description', 'photo'].map(field => `${section}/${field}`)]
  const products = [product, ...['name', 'description', 'kind', 'order-url', 'attributes/{definition_id}', 'collections', 'locations', 'locations/{location_id}', 'publication', 'publication/visibility', 'publication/availability'].map(field => `${product}/${field}`)]
  return [...sections.map(pattern), ...(includesProductEditor ? products.map(path => ({
    ...pattern(path), excluded_values: { product_id: CATALOG_NON_PRODUCT_SEGMENTS }, excluded_query_values: { kind: ['stay'] },
  })) : [])]
}

/** The creation screen and its selected location's address editor share the same draft scope. */
export function productCreatePath(slug: string, query: Record<string, unknown>, address?: string) {
  const params = new URLSearchParams()
  for (const key of ['kind', 'location_id', 'collection_id']) {
    const value = query[key]
    if (typeof value === 'string' && value) params.set(key, value)
  }
  return `/dashboard/${encodeURIComponent(slug)}/products/new${address ? '/address/' + encodeURIComponent(address) : ''}${params.size ? '?' + params : ''}`
}

/** The platform accounts screen: every account, a page at a time, optionally with the one an onboarding link names. */
export function platformAccountsEndpoint(slug: string, offset = 0, user?: string | null, organization?: string | null) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'platform-accounts', offset: String(offset), ...user ? { user } : {}, ...organization ? { organization } : {} })
}

/** The form that starts a conversation with teammates. */
export function teamConversationEndpoint(slug: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'team-conversation' })
}

/** The platform reports screen: the reports of one status. */
export function platformReportsEndpoint(slug: string, status: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'platform-reports', status })
}

/** Google Maps: the list of locations, or one location's leaf (`search` offers a different place). */
export function googleMapsScreenEndpoint(slug: string, location?: string | null, search?: boolean) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'integration', provider: 'google-maps', ...location ? { location } : {}, ...search ? { search: 'true' } : {} })
}

/** The Connections list, filtered to one category (`all` shows every row). */
export function integrationsListEndpoint(slug: string, category = 'all') {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'integrations', category })
}

export function paymentsScreenEndpoint(slug: string, leaf: 'index' | 'payout-method' | 'surcharge' | 'unpaid') {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'payments', leaf })
}

export type TeamLeaf = 'index' | 'member' | 'role'
export function teamScreenEndpoint(slug: string, leaf: TeamLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'team', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type EarningsLeaf = 'index' | 'performance' | 'booking-value' | 'refunds' | 'refund-approval' | 'transactions'
export function earningsScreenEndpoint(slug: string, leaf: EarningsLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'earnings', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type ShippingLeaf = 'index' | 'pickup' | 'zone'
export function shippingScreenEndpoint(slug: string, leaf: ShippingLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'shipping', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type BillingLeaf = 'index' | 'upgrade' | 'change' | 'payments' | 'strategy' | 'managed-ads'
export function billingScreenEndpoint(slug: string, leaf: BillingLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'billing', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}
