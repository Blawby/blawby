import { z } from 'zod'
import { homeCalendarScopeSchema } from './home-calendar-viewport'
import { calendarPresentationSchema, dashboardDocumentReferenceSchema, dashboardPresentationSchema, type DashboardDocumentLink } from './dashboard-presentation'
import { notificationControlSchema } from './device-notifications'
import { insightsIndexSchema } from './insights-contract'
import { memberSchedulingSettingsSchema } from './member-scheduling'
import { parseOpeningHours, parseSpecialHours, type OpeningHours, type SpecialHours } from './reservation-hours'
import { PRODUCT_KINDS } from './product-kinds'
import type { ConversationPage } from './messages-contract'

/** The listing fields Airbnb takes only on its own site: a save of one is finished there, by the host or their assistant. */
export const AIRBNB_ONLY_FIELD_KEYS = ['name', 'description', 'photos', 'amenities', 'max_guests', 'bedrooms', 'bathrooms', 'beds', 'check_in_method', 'wifi', 'directions', 'house_manual'] as const
export type AirbnbOnlyField = typeof AIRBNB_ONLY_FIELD_KEYS[number]

/** The blocks a writer can put at the cursor of a text block, as the Vue editor offered them. */
export const SPLIT_BLOCK_TYPES = ['image', 'faq', 'how_to', 'subscribe'] as const
export type SplitBlockType = typeof SPLIT_BLOCK_TYPES[number]

export const activationTermsSchema = z.object({
  plan: z.string(), currency: z.string(), amount_minor: z.number().int().nonnegative(), unit_amount_minor: z.number().int().nonnegative(),
  trial_end: z.string().nullable(), period_end: z.string().nullable(),
})
export const activationReviewSchema = z.object({
  title: z.string(), detail: z.string(), submit_label: z.string().nullable(), billing_label: z.string().nullable(), cancel_label: z.string(),
  terms: activationTermsSchema,
})
export type ActivationReview = z.infer<typeof activationReviewSchema>

const catalogBadgeSchema = z.object({ label: z.string(), tone: z.enum(['success', 'neutral', 'warning', 'error']) })

const catalogChoiceSchema = z.object({ id: z.string(), label: z.string(), summary: z.string().optional(), image: z.string().nullable().optional() })
const catalogListEditSchema = z.object({
  kind: z.literal('catalog_list_edit'), mode: z.enum(['order', 'add', 'remove', 'move']), resource: z.enum(['sections', 'items']),
  label: z.string(), title: z.string(), save_label: z.string(), cancel_label: z.string(), path: z.string().startsWith('/api/editor/organizations/').optional(),
  selected_ids: z.array(z.string()).min(1).optional(), expected_ids: z.array(z.string()), choices: z.array(catalogChoiceSchema), collection_id: z.string().optional(), location_id: z.string().nullable().optional(),
  targets: z.array(catalogChoiceSchema.extend({ expected_ids: z.array(z.string()), path: z.string().startsWith('/api/editor/organizations/').optional() })).optional(),
  labels: z.object({
    select: z.string().optional(), select_target: z.string().optional(), search: z.string().optional(), empty: z.string().optional(),
    up: z.string().optional(), down: z.string().optional(), use_current: z.string().optional(),
  }),
  create: z.object({ label: z.string(), to: z.string(), document: dashboardDocumentReferenceSchema.optional(),
    native: z.string().optional(), query: z.record(z.string(), z.string()).optional(),
    kind_options: z.array(z.object({ value: z.enum(PRODUCT_KINDS), label: z.string() })).optional(),
  }).optional(),
})
export type CatalogListEdit = z.infer<typeof catalogListEditSchema>

const deleteCatalogSectionSchema = z.object({
  kind: z.literal('delete_catalog_section'), label: z.string(), title: z.string(), detail: z.string(), cancel_label: z.string(),
  path: z.string().startsWith('/api/editor/organizations/'), collection_id: z.string(), return_to: z.string().optional(),
  return_document: dashboardDocumentReferenceSchema.optional(),
})
export type DeleteCatalogSection = z.infer<typeof deleteCatalogSectionSchema>

/** What is asked before a change that cannot be undone; `{value_1}` in its title or detail is the count a bulk action is about to change. */
const confirmationSchema = z.object({ title: z.string(), detail: z.string(), confirm_label: z.string(), cancel_label: z.string() })
const catalogScreenActionSchema = z.discriminatedUnion('kind', [
  catalogListEditSchema, deleteCatalogSectionSchema,
  z.object({ kind: z.literal('remove_product_location'), label: z.string(), title: z.string(), detail: z.string(), cancel_label: z.string(),
    path: z.string().startsWith('/api/editor/organizations/'), product_id: z.string(), location_id: z.string(), return_to: z.string(),
    return_document: dashboardDocumentReferenceSchema }),
  z.object({ kind: z.literal('review_home_activation'), label: z.string(), quote_path: z.string(), submit_path: z.string(), billing_to: z.string(), airbnb_to: z.string(),
    targets: z.array(z.object({ product_id: z.string(), label: z.string(), airbnb_listing_ids: z.array(z.string()) })).min(1) }),
  z.object({ kind: z.literal('set_device_appearance'), label: z.string(), value: z.enum(['system', 'light', 'dark']) }),
  /** Better Auth makes this business the session's active organization, then the post-login route opens it (carrying a checkout plan or a page the reader asked for). */
  z.object({ kind: z.literal('enter_organization'), label: z.string(), organization_id: z.string(), plan: z.string().optional(), redirect: z.string().optional() }),
  z.object({ kind: z.literal('switch_workspace'), label: z.string(), organization_id: z.string().nullable(), to: z.string() }),
  z.object({ kind: z.literal('sign_out'), label: z.string(), confirmation: z.string(), cancel_label: z.string() }),
  /** `to` is the invitation screen, with `{id}` the invitation id read from the pasted link. */
  z.object({ kind: z.literal('join_invitation'), label: z.string(), input_label: z.string(), submit_label: z.string(), cancel_label: z.string(), error: z.string(), to: z.string().includes('{id}') }),
  z.object({ kind: z.literal('delete_workspace'), label: z.string(), confirmation: z.string(), confirmation_label: z.string(),
    confirmation_value: z.literal('DELETE'), cancel_label: z.string(), organization_id: z.string(), return_path: z.string() }),
  z.object({ kind: z.literal('link_login_provider'), label: z.string(), provider: z.enum(['apple', 'google']), return_path: z.string() }),
  z.object({ kind: z.literal('revoke_login_session'), label: z.string(), token: z.string() }),
  /** Connecting a provider account for an integration: Better Auth links it (`linkSocial`), then returns to `return_path` naming the linked account. */
  z.object({ kind: z.literal('connect_integration'), label: z.string(), provider: z.enum(['google', 'facebook', 'discord', 'instagram']), scopes: z.array(z.string()), params: z.record(z.string(), z.string()), return_path: z.string().startsWith('/dashboard/') }),
  /** A Vrbo home authorised in Channex's own page: ask Channex to prepare it, open its page, then read the home's connection again when the host is done. */
  z.object({ kind: z.literal('channex_setup'), label: z.string(), product_id: z.string(), start_path: z.string().startsWith('/api/'), complete_path: z.string().startsWith('/api/'), done_label: z.string(), preparing: z.string() }),
  /** Better Auth's admin impersonation: the host holding the session acts as this person, opening their business when one is named. */
  z.object({ kind: z.literal('impersonate_user'), label: z.string(), user_id: z.string(), organization_id: z.string().optional() }),
  z.object({ kind: z.literal('request_password_reset'), label: z.string(), to: z.literal('/forgot-password'), email: z.string(), notice: z.string() }),
  z.object({ kind: z.literal('reauthenticate'), label: z.string(), return_path: z.string() }),
  z.object({ kind: z.literal('delete_account'), label: z.string(), confirmation: z.string(), confirmation_label: z.string(),
    confirmation_value: z.literal('DELETE'), cancel_label: z.string(), requires_password: z.boolean(), password_label: z.string(),
    linked_apple: z.boolean(), apple_help: z.object({ label: z.string(), to: z.string().url() }).optional() }),
  /** One request the business's own operation takes (publish a language, delete a redirect): confirmed if it names a confirmation, then the document is read again. */
  z.object({ kind: z.literal('request'), label: z.string(),
    requests: z.array(z.object({ path: z.string().startsWith('/api/'), method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']), body: z.record(z.string(), z.unknown()).optional() })).min(1),
    confirm: confirmationSchema.optional(),
    /** Where to go once they succeed, for a request that removes the screen it was made from. */
    return_to: z.string().startsWith('/dashboard/').optional(),
    /** The key of a URL in the last response to open once they succeed: a payment page the server just created. */
    open_response_url: z.string().optional(),
    /** What the screen says once they succeed, as Vue's billing services said who will be in touch. */
    success_label: z.string().optional() }),
  /** A file the reader saves: a CSV the server wrote (`text`) or one an endpoint answers with (`path`). */
  z.object({ kind: z.literal('download'), label: z.string(), filename: z.string(), path: z.string().startsWith('/api/').optional(), text: z.string().optional() }),
  /** Better Auth Stripe's subscription calls, made by the host that holds the session: checkout (a plan change), restoring a cancelled plan, Stripe's billing portal. */
  z.object({ kind: z.literal('start_checkout'), label: z.string(), plan: z.string(), service: z.enum(['managed-ads', 'strategy']).optional() }),
  z.object({ kind: z.literal('restore_subscription'), label: z.string() }),
  z.object({ kind: z.literal('open_stripe_billing_portal'), label: z.string() }),
  z.object({ kind: z.literal('open_billing_portal'), label: z.string(), path: z.string(), return_path: z.string() }),
  /** The document's itinerary, printed or saved as a PDF by the device. */
  z.object({ kind: z.literal('print_itinerary'), label: z.string() }),
])
export type CatalogScreenAction = z.infer<typeof catalogScreenActionSchema>

const chartColor = z.string().regex(/^#[0-9a-f]{6}$/i)
const chartPercent = z.number().min(0).max(100)
/**
 * Bars by period, each split into its sources. A full chart names what it shows (`label`), writes its axis down the right edge (`ticks`, top first) and labels each bar;
 * a bar with `to` opens that period, `selected` is the one shown, and `muted` is one still to come.
 */
const catalogChartSchema = z.object({
  height: z.number().positive(), gap: z.number().nonnegative(), label: z.string().optional(), ticks: z.array(z.string()).optional(),
  /** On a narrow screen a full chart shows five bars around the selected one, with buttons opening the bar before and after. */
  previous_label: z.string().optional(), next_label: z.string().optional(),
  /** Where zero sits, as a percent of the height from the top, when a bar goes below it; each bar's `height` rises from there and its `below` falls from it. */
  zero: chartPercent.optional(),
  bars: z.array(z.object({
    height: chartPercent, segments: z.array(z.object({ height: chartPercent, light: chartColor, dark: chartColor })),
    label: z.string().optional(), spoken: z.string().optional(), selected: z.literal(true).optional(), muted: z.literal(true).optional(), below: chartPercent.optional(),
    to: z.string().optional(), document: dashboardDocumentReferenceSchema.optional(),
  })),
  /** Lines drawn over the bars' periods, as Vue's earnings comparison: each a series of heights, a period with none (still to come) left out of its line. */
  lines: z.array(z.object({ label: z.string(), points: z.array(chartPercent.nullable()), light: chartColor, dark: chartColor })).optional(),
})
const catalogDialogSchema = z.object({
  title: z.string(), steps: z.array(z.object({ label: z.string(), detail: z.string(), icon: z.string(), symbol: z.string() })),
  action: z.object({ label: z.string(), to: z.string(), native: z.string().optional() }), price_line: z.string(),
})

const catalogItinerarySchema = z.object({
  title: z.string(), organization_name: z.string(), address: z.string().nullable(), photo_url: z.string().nullable(), host_name: z.string().nullable(),
  party_size: z.number().int().positive(), confirmation_code: z.string(), paid: z.array(z.object({ amount: z.number().int(), currency: z.string() })),
  schedule: z.discriminatedUnion('unit', [
    z.object({ unit: z.literal('nights'), check_in_date: z.string(), check_out_date: z.string(), check_in_time: z.string().nullable(), check_out_time: z.string().nullable() }),
    z.object({ unit: z.literal('slot'), starts_at: z.string(), ends_at: z.string(), timezone: z.string() }),
  ]),
  house_manual: z.string().nullable().optional(), house_rules: z.array(z.string()).optional(),
})
export type CatalogItinerary = z.infer<typeof catalogItinerarySchema>

const catalogRowSchema = z.object({
  id: z.string(), label: z.string(), summary: z.string().optional(),
  /** Shows the row as a switch in this state; turning it runs the row's request action. */
  checked: z.boolean().optional(),
  /** The row acts on the saved document, so while the form above has unsaved changes it waits, showing this instead of its summary. */
  needs_saved: z.string().optional(),
  /** The label is a section heading of the screen (level 2), not a row that opens something. */
  heading: z.literal(true).optional(),
  /** A heading's people as overlapping round pictures (a name's first letter without one), then how many more there are. */
  avatars: z.array(z.object({ label: z.string(), image: z.string().nullable() })).optional(), avatars_more: z.object({ label: z.string(), spoken: z.string() }).optional(),
  /** Pressing the row scrolls the screen to the group with this id. */
  jump: z.string().optional(),
  search_text: z.string().optional(), lines: z.array(z.string()).optional(), value: z.string().optional(), value_detail: z.string().optional(),
  eyebrow: z.string().optional(), icon: z.string().optional(), symbol: z.string().optional(),
  optional_detail: z.boolean().optional(), image: z.string().nullable().optional(), image_fit: z.enum(['contain', 'cover']).optional(),
  external_url: z.string().nullable().optional(), copy_value: z.string().optional(), to: z.string().optional(),
  /** `tile`: a compact muted card, its label over its value in large type, as a setting's current value that opens its screen. */
  /** `summary`: Vue's month surface: the label, the total in large type and its period centred over the chart, its columns as a legend, then its `open_label` button. */
  card_style: z.enum(['report', 'summary', 'banner', 'offer', 'tile']).optional(), image_size: z.number().positive().optional(),
  chart: catalogChartSchema.optional(), dialog: catalogDialogSchema.optional(),
  avatar: z.literal(true).optional(), photos: z.array(z.string()).optional(),
  /** An avatar's corner mark, as the channel a stay was booked through, and the party beyond this person as "+N" beside it, as Vue's reservation. */
  avatar_mark: z.object({ url: z.string(), label: z.string() }).optional(), avatar_more: z.object({ text: z.string(), label: z.string() }).optional(),
  /** A legend dot before the label, the colour of the row's part of the screen's chart in each scheme. */
  swatch: z.object({ light: z.string(), dark: z.string() }).optional(),
  /** The row's part of its group's whole, 0 to 100, drawn as a bar under its words. */
  share: z.number().min(0).max(100).optional(),
  remove: z.object({ label: z.string(), to: z.string(), document: dashboardDocumentReferenceSchema }).optional(), badge: catalogBadgeSchema.optional(), authorization: z.string().optional(), group: z.string().optional(), plan: z.string().nullable().optional(),
  native: z.string().optional(), display_url: z.string().nullable().optional(),
  kind_options: z.array(z.object({ value: z.enum(PRODUCT_KINDS), label: z.string() })).optional(),
  replace: z.boolean().optional(), append: z.literal(true).optional(), append_group: z.string().optional(), query: z.record(z.string(), z.string()).optional(),
  /** The row's state in its tone: a list row's words and icon take the colour, an editor card leads its label with a dot of it. */
  status: z.enum(['success', 'neutral', 'warning', 'error']).optional(), placeholder: z.boolean().optional(),
  /** Long words shown to this many lines, with `more` to show the rest, as a host's directions or house manual. */
  clamp: z.object({ lines: z.number().int().positive(), more: z.string() }).optional(),
  /** The summary is the record's own title, shown at title size. */
  summary_style: z.literal('title').optional(),
  /** The summary as labelled values side by side, such as check-in beside checkout. */
  /** On a `summary` card, each is a legend line led by a dot in its part's colour (none for a value the chart doesn't draw). */
  columns: z.array(z.object({ label: z.string(), value: z.string(), light: chartColor.optional(), dark: chartColor.optional() })).optional(),
  /** A full-width button at the card's foot opening its `to`, in place of the whole card being a link. */
  open_label: z.string().optional(),
  /** The first few of a record's chosen features, each with its picture, then a line naming how many more there are. */
  /** A feature with a summary is a record's preview, as Vue's recent articles: its picture, or its icon (a Nuxt UI class) on a muted tile, beside its title over its summary. */
  features: z.array(z.object({ label: z.string(), icon: z.string().optional(), summary: z.string().optional(), image: z.string().nullable().optional() })).optional(), more_label: z.string().optional(),
  /** A line under a card's pictures, led by a dot in its status colour, as Vue's note of the pages' tasks. */
  note: z.object({ label: z.string(), status: z.enum(['success', 'neutral', 'warning']) }).optional(),
  /** Choices the action opens in place of going anywhere itself, such as adding photos or a room, or a photo's moves in its grid. Each goes somewhere or makes its request; one that cannot apply is drawn off. */
  menu: z.array(z.object({ id: z.string(), label: z.string(), icon: z.string().optional(), to: z.string().optional(), document: dashboardDocumentReferenceSchema.optional(),
    action: catalogScreenActionSchema.optional(), disabled: z.literal(true).optional() })).optional(),
  /** What the row's own ••• menu is called, for a tile whose menu floats over its picture. */
  menu_label: z.string().optional(),
  screen: z.literal(true).optional(), document: dashboardDocumentReferenceSchema.optional(), action: catalogScreenActionSchema.optional(),
  remove_action: deleteCatalogSectionSchema.optional(),
  device_value: z.literal('appearance').optional(),
  device_value_labels: z.object({ system: z.string(), light: z.string(), dark: z.string() }).optional(),
})
export type CatalogRow = z.infer<typeof catalogRowSchema>

/** What a screen's `rows_from` request answers: provider rows, and the labels of the groups they join. */
export const catalogRowsFromSchema = z.object({ rows: z.array(catalogRowSchema), group_labels: z.record(z.string(), z.string()).optional() })
export type CatalogRowsFrom = z.infer<typeof catalogRowsFromSchema>

/** What a screen's `values_from` request answers: a stored value for each field it names, null when nothing is stored. */
export const catalogValuesFromSchema = z.record(z.string(), z.string().nullable())
export type CatalogValuesFrom = z.infer<typeof catalogValuesFromSchema>

const editLabels = { label: z.string(), cancel_label: z.string(), method: z.literal('POST') }
const catalogFieldEditSchema = z.discriminatedUnion('kind', [
  z.object({ ...editLabels, kind: z.literal('upload_avatar'), path: z.literal('/api/user/avatar'),
    field: z.literal('file'), max_bytes: z.number().int().positive(),
    remove: z.object({ label: z.string(), path: z.literal('/api/auth/update-user'), field: z.literal('image') }).optional() }),
  z.object({ ...editLabels, kind: z.literal('update_profile_name'), path: z.literal('/api/auth/update-user'), save_label: z.string() }),
  z.object({ ...editLabels, kind: z.literal('verify_phone_number'), path: z.literal('/api/auth/phone-number/send-otp'), save_label: z.string(),
    verify: z.object({ path: z.literal('/api/auth/phone-number/verify'), title: z.string(), detail: z.string(), label: z.string(),
      code_label: z.string(), code_length: z.number().int().positive() }) }),
])

const formBodySchema = z.record(z.string(), z.unknown())
const catalogFieldSchema = z.object({
  key: z.string(), label: z.string(), value: z.string(),
  kind: z.enum(['text', 'email', 'phone', 'textarea', 'number', 'money', 'time', 'toggle', 'select', 'radio', 'url', 'tags', 'photos', 'pin', 'place', 'photo', 'upload', 'date', 'datetime', 'order', 'palette', 'navigation', 'options', 'records', 'rich_text']),
  /** A yes-or-no answer drawn as a round × and ✓ beside its label, the choices other than `none` in order; pressing the chosen one again chooses `none`. */
  pair: z.object({ none: z.string() }).optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string(), group: z.string().optional(), description: z.string().optional(),
    /** A plan card's price beside its name and what it includes, each with a check, as Vue's plan chooser. */
    price: z.string().optional(), features: z.array(z.string()).optional(), icon: z.string().optional(), image: z.string().nullable().optional(), body: formBodySchema.optional(), title: z.string().optional(), save_label: z.string().optional(), labels: z.record(z.string(), z.string()).optional(),
    /** Choosing this fills these other fields: a month of a ledger fills the amount still due. */
    sets: z.record(z.string(), z.string()).optional() })).optional(),
  /** Each rule another field must meet for this one to show: one of `values` chosen there, or at least `min_count` of its list chosen, as a group conversation's name once two teammates are in it. */
  visible_when: z.array(z.union([z.object({ field: z.string(), values: z.array(z.string()).min(1) }), z.object({ field: z.string(), min_count: z.number().int().positive() })])).optional(),
  /** The request key and other body keys to copy when it is sent. `local_end_of_day` sends a date as the end of that day on the reader's device. */
  submit: z.object({ key: z.string(), format: z.enum(['text', 'local_end_of_day']), copy: z.record(z.string(), z.string()).optional() }).optional(),
  values: z.array(z.string()).optional(), max_items: z.number().int().positive().optional(),
  optional: z.boolean().optional(), disabled: z.boolean().optional(), min: z.number().optional(), max: z.number().optional(), minor_digits: z.number().int().min(0).max(4).optional(), max_length: z.number().int().positive().optional(), trim: z.literal(true).optional(),
  empty_as_null: z.literal(true).optional(), section: z.literal('details').optional(), placeholder: z.string().optional(), remaining_label: z.string().optional(), display_url: z.string().nullable().optional(),
  playback_url: z.string().nullable().optional(), hint: z.string().optional(), timezone: z.string().optional(),
  /** A line under the control: the zone its times are in. */
  note: z.string().optional(),
  /** A number's common values as chips above it, each setting the number; an empty value clears it. */
  presets: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  /** The words under the control when its value cannot be saved: a money amount it cannot read, a link that is not https. */
  invalid_label: z.string().optional(),
  /** The unit after the value, inside the field: a money field's currency, or kg, cm or %. */
  suffix: z.string().optional(),
  /** A phone field's country picker, as Vue's PhoneInput: its label, its search box's and its empty choice's names, and the country it starts on where the number names none. */
  phone: z.object({ country_label: z.string(), search_label: z.string(), code_label: z.string(), country: z.string().length(2).optional() }).optional(),
  /** The screen's one figure, as Vue's nightly price: large, centred and semibold in its field. */
  prominent: z.literal(true).optional(),
  /** On a tags field picked from grouped choices: the first of the pills that narrow the list to one group. `empty_label` is what a search with no match says. */
  all_label: z.string().optional(),
  /** The field's name as a screen reader says it, the label with its unit in the reader's language. Sent for a field with a `suffix`. */
  accessible_label: z.string().optional(),
  /** A date-and-time field's day when only its time is picked: the key of the form's date field. */
  date_from: z.string().optional(),
  /** A date field that ends what another begins: its earliest day is `days` after that field's date, and its calendar opens there while it has no date of its own. A checkout is a night after check-in; a closure's last day is not before its first. */
  not_before: z.object({ field: z.string(), days: z.number().int().min(0) }).optional(),
  /** A date field's today: the day it is where its dates are, by the server's clock. Its calendar opens on that month and rings that day. */
  today: z.string().optional(),
  /** What follows the chosen value: its note, its today, and the link to a related record. */
  per_choice: z.object({ field: z.string(), values: z.record(z.string(), z.object({
    note: z.string().optional(), today: z.string().optional(),
    link: z.object({ label: z.string(), to: z.string().startsWith('/dashboard/') }).optional(),
  })) }).optional(),
  display_value: z.string().optional(), empty_label: z.string().optional(), badge: catalogBadgeSchema.optional(),
  /** A choice field's map: what each choice would show guests, so the owner sees the pin or area before saving. */
  map_preview: z.object({ previews: z.record(z.string(), z.object({ embed_url: z.string().url().nullable(), title: z.string(), caption: z.string() })), empty: z.string() }).optional(),
  /** The example each choice stands for, with an optional picture to draw while none is selected. */
  choice_preview: z.object({
    previews: z.record(z.string(), z.union([z.object({ image: z.string(), caption: z.string() }), z.object({ document: z.string().startsWith('/api/'), caption: z.string() })])),
    empty: z.object({ image: z.string(), caption: z.string() }).optional(),
  }).optional(),
  /** An options field's value is the body the product save takes: its options, the variants they multiply into and the stock counts changed, one request. */
  goods_options: z.object({
    currency: z.string(), minor_digits: z.number().int().min(0).max(4),
    locations: z.array(z.object({ id: z.string(), title: z.string() })),
    photos: z.array(z.object({ id: z.string(), label: z.string(), url: z.string().nullable() })),
    options: z.array(z.object({ name: z.string(), values: z.array(z.string()), swatches: z.record(z.string(), z.array(z.string())).optional() })),
    variants: z.array(z.object({ id: z.string(), option_values: z.array(z.string()), name: z.string(), price_id: z.string().nullable(), price: z.string(), sku: z.string(),
      media_asset_id: z.string().nullable(), inventory_tracked: z.boolean(), inventory_policy: z.enum(['deny', 'continue']) })),
    levels: z.array(z.object({ variant_id: z.string(), location_id: z.string(), available: z.number() })),
    labels: z.record(z.string(), z.string()),
  }).optional(),
  /** An upload field's value is the asset id the upload answers with: a photo or a PDF chosen on the device and posted to `path` as `field`. */
  upload: z.object({ path: z.string().startsWith('/api/'), field: z.enum(['image', 'file']), accept: z.enum(['image', 'pdf']), max_bytes: z.number().int().positive(),
    choose_label: z.string(), replace_label: z.string(), remove_label: z.string(), file_name: z.string().optional(),
    /** The words of a photos field: moving a photo earlier, and the two ways choosing a file fails. */
    move_earlier_label: z.string().optional(), unavailable_label: z.string().optional(), unverified_label: z.string().optional() }).optional(),
  /** Gallery tools belonging to an ordered media field. Category changes save on the asset, independently of its placement. */
  gallery: z.object({
    asset_path: z.string().startsWith('/api/'),
    categories: z.array(z.object({ value: z.string(), label: z.string(), writable: z.boolean() })),
    asset_categories: z.record(z.string(), z.string()), default_category: z.string(), empty_illustration: z.string(),
    video: z.object({ max_bytes: z.number().int().positive(), poster_bytes: z.number().int().positive() }),
    labels: z.object({ category: z.string(), all: z.string(), select: z.string(), done: z.string(), remove: z.string(),
      empty: z.string(), no_matches: z.string(), video: z.string(), category_failed: z.string() }),
  }).optional(),
  /** A palette's value is its JSON: six roles in a light and a dark mode, each a #RRGGBB color. */
  palette: z.object({
    roles: z.array(z.object({ role: z.string(), label: z.string(), rule: z.string() })), modes: z.array(z.string()),
    /** Each mode's name in the reader's language, over its preview card and beside its colours. */
    mode_labels: z.record(z.string(), z.string()),
    starters: z.array(z.object({ id: z.string(), label: z.string(), palette: z.record(z.string(), z.record(z.string(), z.string())) })),
    labels: z.object({ starters: z.string(), starters_hint: z.string(), colors: z.string(), role: z.string(), use_starter: z.string(), color: z.string(), below: z.string(), note: z.string() }),
    preview: z.object({ label: z.string(), heading: z.string(), detail: z.string().nullable(), action: z.string() }),
    reset: z.object({ label: z.string(), path: z.string() }).optional(),
  }).optional(),
  /**
   * A repeating record's value is a JSON array of rows, each an object of the typed text of its columns (and the row's `id`, kept so a save names the record it edits).
   * On save a `choice` column is one of its `choices` values, a `money` column is minor units, a `scaled` one is the text times `scale` rounded to a whole number, an `integer` one a number, a `time` one an HH:MM clock time and a `flag` one a switch sent as 1 or 0; an empty optional column is null and a row with every column empty is dropped.
   */
  records: z.object({
    columns: z.array(z.object({ key: z.string(), label: z.string(), hint: z.string().optional(), kind: z.enum(['text', 'choice', 'time', 'flag', 'money', 'scaled', 'integer']), minor_digits: z.number().int().min(0).max(4).optional(),
      choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
      scale: z.number().int().positive().optional(), suffix: z.string().optional(), optional: z.boolean().optional() })).min(1),
    /** Each row's legend and its remove control, with `{value_1}` the row's number. */
    item_label: z.string(), remove_label: z.string(), add_label: z.string(),
    /** Present when the order matters: each row can move up or down, with `{value_1}` the row's number. */
    move_up_label: z.string().optional(), move_down_label: z.string().optional(),
    /** Each row is sent as the array of its columns' values in order, not as an object. */
    as_arrays: z.boolean().optional(),
  }).optional(),
  /** A site's navigation: its stored JSON (empty while automatic), the pages a link can name and every word the editor shows. */
  navigation: z.object({
    pages: z.array(z.object({ id: z.string(), title: z.string(), path: z.string() })),
    limits: z.object({ header: z.number(), children: z.number(), columns: z.number(), links: z.number() }),
    labels: z.record(z.string(), z.string()),
  }).optional(),
  /**
   * A rich text field's value is Markdown, edited as formatted text. `split_insert` lets the writer put a block at the cursor: the form is saved with the text before the cursor
   * as this field and, when text followed it, `rest` holding that text at `rest_key` inserted into the request body's `list` after position `index`; then the chosen block's
   * form opens at `to` (`{id}` is a record the save created), placed between the two.
   */
  rich_text: z.object({
    labels: z.object({ bold: z.string(), italic: z.string(), link: z.string(), link_url: z.string(), remove_link: z.string(), apply: z.string(), heading_2: z.string(), heading_3: z.string(),
      quote: z.string(), bulleted_list: z.string(), numbered_list: z.string(), divider: z.string(), insert: z.string(),
      unavailable: z.string(), split_failed: z.string() }),
    split_insert: z.object({ list: z.string(), index: z.number().int().min(0), rest: formBodySchema, rest_key: z.string(),
      choices: z.array(z.object({ value: z.enum(SPLIT_BLOCK_TYPES), label: z.string(), to: z.string() })).min(1) }).optional(),
  }).optional(),
  /** A field the form shows but does not send: the map of a step that only previews the pin. */
  display_only: z.literal(true).optional(),
  /** A money field that may be negative: a refund recorded on a stay. */
  signed: z.literal(true).optional(),
  /** An optional field left empty is left out of the request, where an empty value would be refused. */
  omit_empty: z.literal(true).optional(),
  /** Keys that change to empty when this field's text changes by the reader: an edited address no longer places its pin. */
  clears: z.array(z.string()).optional(),
  /** A photos field's value is its asset ids in order, up to `max_items`, each posted through `upload`; `display_urls` shows the saved ones. */
  display_urls: z.record(z.string(), z.string()).optional(),
  /** A photos field that sends each asset as an object: `key` holds the asset id, `first` merges beside the first photo and `rest` beside the others (a post's cover, then its gallery). */
  /** Each chosen photo is sent as an object of `key` (its asset) and these members. With `into` they are appended to the array at that path of the request body instead of replacing the field's own key, so several photo fields can fill one list. */
  entry: z.object({ key: z.string(), first: z.record(z.string(), z.string()), rest: z.record(z.string(), z.string()), into: z.string().optional() }).optional(),
  /** A pin's value is `{latitude, longitude}` JSON, sent under `target` (at the top of the body when `target` is empty). The reader moves the map under a fixed marker; `approximate_when` shows an area in place of the marker. */
  pin: z.object({ target: z.string(), interactive: z.boolean(), source: z.string().optional(), city_key: z.string().optional(), region_key: z.string().optional(), country_key: z.string().optional(),
    approximate_when: z.object({ field: z.string(), value: z.string() }).optional(), style_url: z.string().url(), move_label: z.string(), loading_label: z.string(), failed_label: z.string(), lookup_failed_label: z.string() }).optional(),
  /** A place search fills the address fields it names from the place the reader chooses. */
  place: z.object({ autocomplete_path: z.string().startsWith('/api/'), details_path: z.string().startsWith('/api/'), /** `address` searches street addresses; left out, the search finds businesses. */
    purpose: z.literal('address').optional(), targets: z.partialRecord(z.enum(['country', 'address', 'address_line_2', 'city', 'state', 'zip_code', 'timezone', 'name', 'place_id']), z.string()),
    attribution: z.string(), no_address_label: z.string(), search_failed_label: z.string(), details_failed_label: z.string(), empty_label: z.string(), min_length: z.number().int().positive() }).optional(),
  edit: catalogFieldEditSchema.optional(), media_kind: z.enum(['image', 'video', 'any', 'document']).optional(),
}).refine(field => field.kind !== 'tags' || field.values !== undefined, { path: ['values'], message: 'Tag controls require saved values' })
  .refine(field => field.kind !== 'rich_text' || field.rich_text !== undefined, { path: ['rich_text'], message: 'A rich text field names its controls' })
  .refine(field => (field.kind !== 'date' && field.kind !== 'datetime') || field.today !== undefined, { path: ['today'], message: 'A date field names its today' })
  // Choices sorted under days can leave a day with none, so such a radio says what an empty day means.
  .refine(field => field.kind !== 'radio' || (Boolean(field.choices?.length) && !field.choices!.some(choice => choice.group)) || field.empty_label !== undefined, { path: ['empty_label'], message: 'A radio of grouped or no choices names its empty label' })
export type CatalogField = z.infer<typeof catalogFieldSchema>

const calendarLink = { to: z.string(), document: dashboardDocumentReferenceSchema }
const dateGridSchema = z.object({
  title: z.string(), weekdays: z.array(z.string()).length(7),
  months: z.array(z.object({ ...calendarLink, key: z.string(), label: z.string(),
    days: z.array(z.object({ ...calendarLink, date: z.string(), label: z.string(), accessibility_label: z.string(),
      in_month: z.boolean(), today: z.boolean(), entries: z.array(z.string()),
      unavailable: z.boolean().optional(), entry_rows: z.array(catalogRowSchema).optional(), overflow_label: z.string().optional() })),
  })),
})
const calendarFilterSchema = z.object({
  label: z.string(), value: z.string(),
  choices: z.array(z.object({ ...calendarLink, value: z.string(), label: z.string(), image: z.string().nullable().optional() })),
})
const calendarDateChange = { path: z.string().startsWith('/api/dashboard/places/'), method: z.literal('PUT'), readback: z.string().startsWith('/api/'), location_id: z.string(), label: z.string() }
const businessCalendarSchema = z.object({
  view: z.enum(['list', 'month', 'year', 'homes', 'places', 'availability']), month: z.string(), date: z.string(), timezone: z.string(), day: z.string().optional(),
  organization_id: z.string(), location_hint: z.string().optional(), location_filter: calendarFilterSchema.optional(), kind_filter: calendarFilterSchema.optional(),
  assignee_filter: calendarFilterSchema.optional(), clear_filters: z.object({ ...calendarLink, label: z.string() }).optional(),
  date_picker: z.object({ ...calendarLink, label: z.string(), value: z.string(), input_key: z.literal('month'), path_parameter: z.literal('path') }).optional(),
  search: z.object({ ...calendarLink, label: z.string(), empty_label: z.string(), value: z.string(), input_key: z.literal('q'), path_parameter: z.literal('path') }).optional(),
  operation: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inventory'), mode: z.enum(['homes', 'places']), endpoint: z.string(), location_id: z.string().optional(),
      product_id: z.string().optional(),
      /** The homes grid's scope and first dates, read with this document so the grid draws without a read of its own. */
      scope: homeCalendarScopeSchema.optional(),
      labels: z.object({ blocked: z.string(), available: z.string() }).optional(),
      /** The places grid: its words, the routes that move its window and the form that edits a selection of days. */
      places: z.object({
        labels: z.object({ previous: z.string(), next: z.string(), previous_month: z.string(), next_month: z.string(), today: z.string(), blocked: z.string(), closed: z.string(), free: z.string(),
          booked: z.string(), edit: z.string(), cancel: z.string(), loading: z.string(), empty: z.string(), empty_image: z.string(), retry: z.string(), load_error: z.string(), grid: z.string(),
          /** A selection's words: "{value_1} selected" rows, and its length in days. */
          selected: z.string(), one_day: z.string(), days: z.string() }),
        /** The reader's language, for the grid's dates. */
        locale: z.string(),
        step: z.object({ previous: z.string(), next: z.string(), previous_month: z.string(), next_month: z.string(), today: z.string() }),
        edit_to: z.string(), presentation: calendarPresentationSchema,
      }).optional() }),
  ]).optional(),
  availability: z.object({ title: z.string(), detail: z.string(), status: z.enum(['available', 'blocked']),
    action: z.discriminatedUnion('kind', [
      z.object({ ...calendarLink, kind: z.literal('route'), label: z.string() }),
      z.object({ ...calendarDateChange, kind: z.literal('submit'), body: z.object({ from: z.string(), to: z.string(), closed: z.boolean(), updated_at: z.string() }) }),
    ]).optional(),
  }).optional(),
  selection: z.object({ ...calendarDateChange, updated_at: z.string(),
    /** The reader's language, for the chosen days; `block` and `open` name the action before days are chosen, `block_days` and `open_days` after, with the count as {value_1}. */
    locale: z.string(),
    labels: z.object({ cancel: z.string(), block: z.string(), open: z.string(), block_days: z.string(), open_days: z.string(), selected: z.string(), one_day: z.string(), days: z.string(),
      choose_start: z.string(), start_hint: z.string(), choose_end: z.string(), selected_days: z.string() }),
  }).optional(),
})
export type BusinessCalendarScreen = z.infer<typeof businessCalendarSchema>

/**
 * A conversation: its first page as the messages route answers it, the wording the thread shows, and where it reads again.
 * The renderer owns the transcript, the composer and the sheet; a refresh reads `api_path` again.
 */
const threadSchema = z.object({
  conversation_id: z.string(), api_path: z.string().startsWith('/api/messages/'), personal: z.boolean(), org_slug: z.string().nullable(), viewer_user_id: z.string(),
  /** What the business calls the people it serves: invitations and reports name them. */
  party: z.enum(['clients', 'guests']), party_label: z.string(), locale: z.string(),
  labels: z.record(z.string(), z.string()),
  page: z.custom<ConversationPage>(value => typeof value === 'object' && value !== null && 'conversation' in value && 'entries' in value),
})
export type ThreadScreen = z.infer<typeof threadSchema>

/** The ordered steps and their display text, used in the first document and when an answer changes the rest of the plan. */
export const catalogStepsSchema = z.array(z.object({
  id: z.string(), title: z.string(), progress: z.string(), detail: z.string().optional(), next_label: z.string().optional(), fields: z.array(z.string()),
  finish: z.object({ label: z.string(), when: z.array(z.object({ field: z.string(), values: z.array(z.string()).min(1) })).min(1) }).optional(),
  apply: z.object({ response_key: z.string(), field: z.string() }).optional(),
})).min(1)

const catalogScreenSchema = z.object({
  date_grid: dateGridSchema.optional(), business_calendar: businessCalendarSchema.optional(), thread: threadSchema.optional(),
  title: z.string(), availability_context: z.object({
    organization_id: z.string(), member_id: z.string(), can_manage: z.boolean(), calendar_sync: z.boolean(),
    scheduling: memberSchedulingSettingsSchema.nullable(),
  }).optional(), schedule_control: z.object({
    kind: z.enum(['timezone', 'weekly', 'time_off', 'name', 'photo', 'bio', 'published', 'google_calendar']),
    lead: z.string().optional(), labels: z.record(z.string(), z.string()),
    save_label: z.string(), cancel_label: z.string(), scheduling_path: z.string(),
    calendar_path: z.string().optional(), authorization_path: z.string().optional(), billing_to: z.string().optional(),
    /** A photo control offers the signed-in account's photo, or a workspace image that can be uploaded or picked from the library. */
    account_photo: z.literal(true).optional(),
    media_upload: z.object({ path: z.string().endsWith('/media/upload'), max_bytes: z.number().int().positive() }).optional(),
    default_start: z.string().optional(), default_end: z.string().optional(),
    /** Today where the member's schedule is, by the server's clock: time off's calendar opens on it. Present once the schedule has a time zone. */
    today: z.string().optional(),
    weekday: z.number().int().min(0).max(6).optional(), max_length: z.number().positive().optional(),
    options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  }).optional(), /** A preview in a full-screen frame: a signed website, or rows of private content or choices from its document. */
  preview: z.object({ url: z.string().nullable(), title: z.string(), error: z.string().optional(), rows: z.array(catalogRowSchema).optional(),
    labels: z.object({ close: z.string(), desktop: z.string(), mobile: z.string(), device: z.string(), choose_device: z.string() }) }).optional(),
  destination: z.object({ view: z.string(), query: z.record(z.string(), z.string()) }).optional(),
  toolbar: z.array(catalogRowSchema).optional(),
  intro: z.object({ title: z.string().optional(), rows: z.array(catalogRowSchema) }).optional(),
  /** Photos shown across the top, one to a page. */
  /** The photos the screen opens with, one to a page, with what its previous and next buttons are called. */
  gallery: z.object({ label: z.string(), urls: z.array(z.string()), previous_label: z.string(), next_label: z.string() }).optional(),
  /** What a reservation's travel itinerary prints; shown by a row whose action is `print_itinerary`. */
  itinerary: catalogItinerarySchema.optional(),
  card_layout: z.object({ image_ratio: z.number().positive(), missing_image_label: z.string() }).optional(),
  search: z.object({ label: z.string(), empty_label: z.string() }).optional(),
  /** The search palette opened over the dashboard: the business's records read from `results_path`, then this document's rows, filtered by what is typed. */
  palette: z.object({ title: z.string(), placeholder: z.string(), results_path: z.string().optional(), /** Other documents whose rows the palette also searches: the screens this Menu opens. */ documents: z.array(z.string().startsWith('/api/')).optional(), empty_label: z.string(), failure_label: z.string(), close_label: z.string(), groups: z.record(z.string(), z.string()), fallback_group: z.string() }).optional(),
  rows: z.array(catalogRowSchema), cards: z.array(catalogRowSchema).optional(), fields: z.array(catalogFieldSchema),
  /** The pane header's actions, last the primary: a picture alone is a round button (its `menu` opens choices), a label alone a text button. */
  header_actions: z.array(catalogRowSchema).optional(), insights: insightsIndexSchema.nullable().optional(),
  permissions: z.object({ payments: z.boolean(), billing: z.boolean(), team: z.boolean(), invite: z.boolean() }).optional(),
  footer_links: z.array(z.object({ label: z.string(), to: z.string() })).optional(),
  link_cards: z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), open_label: z.string(),
    copy_label: z.string(), copied_label: z.string(), copy_error: z.string() })).optional(),
  install_prompt: z.object({ label: z.string(), detail: z.string(), button_label: z.string(), image: z.string(), image_size: z.number().positive() }).optional(),
  edit_label: z.string().optional(), done_label: z.string().optional(), primary_action: catalogRowSchema.optional(),
  /** The one action floating over the bottom of the pane, as an editor's View. */
  floating_action: catalogRowSchema.optional(),
  /**
   * Picking several rows at once while the URL carries `select=1`, as Vue's Manage photos: the words of the screen that takes over, and what each action does
   * to the picked rows. An action sends them in one request under `key`, each as its entry in `items` or as its id; one with `choices` first asks which.
   */
  bulk_edit: z.object({ title: z.string(), close_label: z.string(), deselect_label: z.string(), count_label: z.string(), select_label: z.string(),
    actions: z.array(z.object({ id: z.string(), label: z.string(), icon: z.string(), tone: z.literal('error').optional(),
      path: z.string().startsWith('/api/'), method: z.enum(['POST', 'PUT', 'DELETE']), key: z.string(), items: z.record(z.string(), z.unknown()).optional(),
      choices: z.array(z.object({ value: z.string(), label: z.string(), image: z.string().nullable().optional(), body: z.record(z.string(), z.unknown()) })).optional(),
      save_label: z.string().optional(), cancel_label: z.string().optional(), confirm: confirmationSchema.optional() })) }).optional(),
  groups: z.array(z.object({
    id: z.string(), label: z.string(), pinned: z.boolean().optional(),
    /** The picture over a group's `empty_label` when it has no rows, as Vue's empty states. */
    empty_illustration: z.string().optional(),
    /** Where the heading leads, as a calendar list's day opens that day. */
    to: z.string().optional(),
    /** Said under the heading while the group has no rows; a group without it is left out. */
    empty_label: z.string().optional(),
    list: z.object({ empty_title: z.string(), empty_illustration: z.string(), edit_label: z.string(), done_label: z.string(),
      add_id: z.string().optional(), order_id: z.string().optional(), remove_id: z.string().optional(), move_id: z.string().optional(),
    }).optional(),
  })).optional(),
  filters: z.array(z.object({ value: z.string(), label: z.string(), to: z.string().optional(), document: dashboardDocumentReferenceSchema.optional() })).optional(),
  /** Heading over the rows flagged `optional_detail`, the details not added yet. */
  add_detail_label: z.string().optional(),
  filter_label: z.string().optional(), active_filter: z.string().optional(), /** Cards: raised editor cards. Grid: the rows with a picture as square tiles, the rest as rows below them. */
  row_style: z.enum(['cards', 'grid']).optional(), filter_style: z.literal('segmented').optional(),
  revision: z.string().optional(), save_label: z.string().optional(), cancel_label: z.string().optional(), close_on_save: z.boolean().optional(),
  /** The save moves money or removes something for good, so its button is Vue's error colour, as Approve refund. */
  save_destructive: z.literal(true).optional(),
  /** Shown after a save the connected Airbnb listing does not receive: the owner makes the same change there. */
  /** Airbnb didn't take a saved change: `body` names the `fields` as `{value_1}`; `assistants` open their `chat` with `prompt`, its `{value_2}` the save's fields, to update it in the reader's browser, `extension` is
   * hidden once one is detected, phones get `desktop_only`, and `diy_label` opens the field's Airbnb page beside `help_label`'s article. */
  airbnb_notice: z.object({ locale: z.string(), title: z.string(), body: z.string(), locked: z.string(), fields: z.record(z.enum(AIRBNB_ONLY_FIELD_KEYS), z.string()),
    prompt: z.string(), review: z.string(), assistants: z.array(z.object({ label: z.string(), chat: z.string() })), extension: z.object({ text: z.string(), links: z.array(z.object({ label: z.string(), url: z.string() })) }),
    desktop_only: z.string(), diy_label: z.string(), help_label: z.string(), done_label: z.string() }).optional(),
  /** Each step shows the named fields and is sent before the next opens. `apply` copies a response value into an empty field. */
  steps: catalogStepsSchema.optional(),
  active_step: z.string().optional(),
  back_step_label: z.string().optional(),
  /** A screen with nothing to show opens this dashboard path in its place. */
  redirect_to: z.string().startsWith('/dashboard/').optional(),
  lead: z.string().optional(), back_to: z.string().optional(), back_label: z.string().optional(),
  /** Back is drawn as a labelled button among the screen's controls, and the header keeps the large title. */
  back_style: z.literal('button').optional(), desktop_cancel: z.literal(true).optional(),
  selection: z.literal('single').optional(), selection_label: z.string().optional(), device_control: z.enum(['notifications', 'member_schedule']).optional(),
  location_hours: z.object({
    kind: z.enum(['timezone', 'weekly']), location_id: z.string(), updated_at: z.string(), path: z.string().startsWith('/api/dashboard/locations/'),
    timezone: z.string(), opening_hours: z.custom<OpeningHours>(value => {
      try { parseOpeningHours(value); return true } catch { return false }
    }), special_hours: z.custom<SpecialHours>(value => {
      try { parseSpecialHours(value); return true } catch { return false }
    }),
    weekday: z.number().int().min(0).max(6).optional(), options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
    labels: z.record(z.string(), z.string()), default_start: z.string().optional(), default_end: z.string().optional(),
    second_start: z.string().optional(), second_end: z.string().optional(),
  }).optional(),
  organization_calendar: z.object({
    api_path: z.string(), authorization_path: z.string(), scopes: z.array(z.string()), entitled: z.boolean(),
    labels: z.object({ retry: z.string(), connect: z.string(), disconnect: z.string(), disconnect_confirmation: z.string(), cancel: z.string(),
      locked: z.string().optional(), connected: z.string().optional(), checking: z.string(), bookings: z.string(), disconnecting: z.string(), coverage: z.string(),
      conflict_detail: z.string(), bookings_detail: z.string(), failure: z.string().optional() }), calendar_link: z.string().optional(),
    calendar: z.object({ account_id: z.string(), calendar_id: z.string(), calendar_name: z.string(),
      created_at: z.string(), revision: z.string(), updated_at: z.string(),
      status: z.enum(['active', 'disabled', 'error']), last_error: z.string().nullable() }).passthrough().nullable(),
    connected_through: z.object({ name: z.string(), email: z.string() }).nullable(), cleanup_pending: z.boolean(), coverage: z.object({ members: z.number(), checking: z.number() }).nullable(),
  }).optional(),
  /** Connect a location to the Google Maps place the host picks: predictions as they type, then the confirmed import. */
  place_search: z.object({ organization_id: z.string(), location_id: z.string(), autocomplete_path: z.literal('/api/dashboard/google-places/autocomplete'),
    sync_path: z.literal('/api/integrations/google-places/sync'), label: z.string(), description: z.string(), connecting_label: z.string(), failure: z.string(), initial: z.string() }).optional(),
  /** The Airbnb sync checklist: connect an account, check the listings that sync, add what Airbnb left out, apply, and follow the background work. Data reads through `api_path`. */
  airbnb_sync: z.object({ api_path: z.string().startsWith('/api/organizations/'), entitled: z.boolean(), can_manage: z.boolean(), products_to: z.string().startsWith('/dashboard/'),
    billing_to: z.string().optional(), quote_path: z.string().startsWith('/api/organizations/').optional(), noun: z.string(), plural: z.string(), labels: z.record(z.string(), z.string()), members_path: z.string().optional() }).optional(),
  /** Moving from Hostaway: read the account with its API secret, match listings to homes, move their rules, blocked dates and stays, check Airbnb. */
  hostaway_migration: z.object({ api_path: z.literal('/api/dashboard/stays/migration'), airbnb_to: z.string().startsWith('/dashboard/'),
    instructions_url: z.string().url(), messages: z.record(z.string(), z.string()) }).optional(),
  notification_control: notificationControlSchema.optional(),
  commit: z.discriminatedUnion('kind', [
    /** The plan the form's `plan` choice names, bought through the host's Better Auth Stripe checkout. */
    z.object({ kind: z.literal('start_checkout'), service: z.enum(['managed-ads', 'strategy']).optional() }),
    z.object({ kind: z.literal('save_notification_preferences'), path: z.string(), method: z.literal('PATCH'), body: z.object({ category: z.string() }) }),
    /** The business settings operation `update_organization_settings` (MCP) shares: each field's key is a dotted path into its body, merged over `base`. */
    z.object({ kind: z.literal('save_organization_settings'), path: z.string().startsWith('/api/dashboard/settings?org='), method: z.literal('PATCH'),
      base: z.record(z.string(), z.unknown()).optional(), return_to: z.string().startsWith('/dashboard/').optional(),
      /** A saved name leaves social cards to regenerate; the form runs that refresh to its end. */
      social_cards: z.object({ path: z.string().startsWith('/api/editor/organizations/'), label_failed: z.string(), retry_label: z.string(), updating_label: z.string(), done_label: z.string() }).optional() }),
    /** A new record (a redirect) sent as one request: each field's key is a dotted path into its body; a chosen option's `body` merges beside the field. `return_to` may name the created record as `{id}`. */
    z.object({ kind: z.literal('submit_request'), path: z.string().startsWith('/api/'), method: z.enum(['POST', 'PUT', 'PATCH']), base: z.record(z.string(), z.unknown()).optional(), return_to: z.string().startsWith('/dashboard/').optional(), idempotency_key: z.string().optional(),
      /** The response key naming the dashboard path to open next, for a guide whose server names its next step. */
      return_key: z.string().optional(),
      /** The response key naming the organization this request created, which the host reports to its analytics. */
      created_organization_key: z.string().optional(),
      /** The response path (dotted) naming the record the request made, for `{id}` in `return_to` when the response is not shaped `{id}` or `{product: {id}}`. */
      id_key: z.string().optional(),
      /** A form of steps: the step's id goes under this key, and the response's `next_key` names the step that follows. */
      step_key: z.string().optional(), next_key: z.string().optional(), steps_key: z.string().optional(), next_failed_label: z.string().optional(),
      /** A refusal the reader may override: its `code`, the `detail` said with each line of the error's `items_key` list, and, for a reader allowed to, a button that sends the same answers with `base` added. */
      override: z.object({ code: z.string(), detail: z.string(), items_key: z.string(), label: z.string().optional(), base: z.record(z.string(), z.unknown()) }).optional(),
      /** A second button that sends the same answers as a different action, such as saving a guide's progress and leaving it. */
      exit: z.object({ label: z.string(), base: z.record(z.string(), z.unknown()),
        /** What the button reads while this field is still empty: leaving then saves nothing. */
        empty: z.object({ field: z.string(), label: z.string() }).optional() }).optional() }),
    z.object({ kind: z.literal('save_catalog_fields'), resource: z.enum(['collection', 'product']),
      path: z.string().startsWith('/api/editor/organizations/'), method: z.enum(['POST', 'PATCH', 'PUT']),
      body: z.record(z.string(), z.union([z.string(), z.null()])).optional(), record_id: z.string().optional(),
      readback_row: z.object({ collection: z.enum(['locations', 'publications']), key: z.enum(['location_id', 'organization_id']), id: z.string() }).optional(),
      return_path_template: z.string().startsWith('/dashboard/').optional(), return_document_template: dashboardDocumentReferenceSchema.optional(),
    }),
  ]).optional(),
  /** The logo and the logo for dark backgrounds: each is a picked image with a shape and a focus point, saved through the one settings operation. */
  logo_edit: z.object({
    organization_id: z.string(), path: z.string().startsWith('/api/dashboard/settings?org='),
    upload: z.object({ path: z.string(), field: z.string(), max_bytes: z.number() }),
    logos: z.array(z.object({ slot: z.enum(['logo', 'logo_dark']), title: z.string(), hint: z.string(), picker_title: z.string(), asset_id: z.string().nullable(), preview_url: z.string().nullable(),
      presentation: z.object({ shape: z.enum(['original', 'square', 'circle']), focus: z.object({ x: z.number(), y: z.number() }) }) })),
    labels: z.record(z.string(), z.string()),
  }).optional(),
  localization: z.object({
    organization_id: z.string(), resource_type: z.enum(['collection', 'product', 'organization', 'business_location', 'content_document', 'article_category']), resource_id: z.string(), resource_label: z.string(),
    fields: z.array(z.object({ key: z.string(), label: z.string(), source: z.union([z.string(), z.array(z.string())]).nullable(), kind: z.enum(['text', 'string-list']).optional(), multiline: z.boolean().optional(), rows: z.number().optional() })), settings_path: z.string(),
    /** Opened by a row of the list this document shows rather than by a button of its own. */
    row_trigger: z.boolean().optional(),
    /** The page's own title, summary and section text, translated as the page's variant for that language. */
    page: z.boolean().optional(),
    /** The editor's words, set once for every translatable record. */
    labels: z.record(z.string(), z.string()).optional(), endpoint: z.string().optional(),
  }).optional(),
  /** The words of choosing a photo already in the library, shared by every photo field of the screen. */
  media_library: z.object({ label: z.string(), empty: z.string(), failed: z.string(), close: z.string() }).optional(),
  /** The words under a required field left empty, shared by every field of the screen. */
  required_label: z.string().optional(),
  allow_unchanged: z.boolean().optional(),
  /** Run once when the screen opens, as a plan chosen on the pricing page starts its checkout. */
  auto_action: catalogScreenActionSchema.optional(),
  empty_group: z.string().optional(), empty_title: z.string().optional(), empty_illustration: z.string().optional(),
  /** Under the empty title, a line saying what to do and the button that does it, as Vue's "Add your first location". */
  empty_detail: z.string().optional(), empty_action: z.object({ label: z.string(), to: z.string() }).optional(),
  presentation: dashboardPresentationSchema.optional(), auto_open: z.string().optional(), create_open: z.string().optional(),
  card_image_size: z.number().positive().optional(), image_size: z.number().positive().optional(), empty_image_size: z.number().positive().optional(),
  page_size: z.number().int().positive().optional(), more_label: z.string().optional(),
  issues: z.array(z.object({ group: z.string(), title: z.string(), detail: z.string() })).optional(),
  /**
   * Rows only a provider can answer, read after the screen paints from this one request: its rows replace the painted rows of the same id and the
   * rest join their groups, with the group labels it names. `loading_label` is said while it reads; a failure is said with its reason and read again when tapped.
   */
  rows_from: z.object({ path: z.string().startsWith('/api/'), loading_label: z.string() }).optional(),
  /**
   * Stored values read after the screen paints from this one request, keyed by field: the named fields and Save stay off, saying `loading_label`, until it
   * answers. A failure is said in those fields with Save still off and `retry_label` reads again. It is for a value that lives in a file, so the screen's own
   * read stays one D1 batch.
   */
  values_from: z.object({ path: z.string().startsWith('/api/'), loading_label: z.string(), retry_label: z.string(), fields: z.array(z.string()).min(1) }).optional(),
})
export type CatalogScreen = z.infer<typeof catalogScreenSchema>

/** The kinds whose typed value the form checks beyond its being filled in; each such field names what it says under itself when the check fails. */
export const CHECKED_KINDS = ['money', 'url', 'number', 'time', 'datetime', 'records', 'navigation', 'palette'] as const
export type CheckedKind = typeof CHECKED_KINDS[number]
export const isCheckedKind = (kind: string): kind is CheckedKind => (CHECKED_KINDS as readonly string[]).includes(kind)

/** A screen read by the dashboard, with its presentation. The server finishes it with the words each field shows when it cannot be saved, and refuses to send one without them. */
export const catalogScreenDocumentSchema = catalogScreenSchema.required({ presentation: true })

export type CatalogScreenDocument = z.infer<typeof catalogScreenDocumentSchema>

/** A catalog filter selected from the workspace tab, guided setup, or the filter control. */
export function catalogFilterLink(slug: string, kind = 'all'): DashboardDocumentLink {
  const base = `/dashboard/${encodeURIComponent(slug)}/products`
  const filter = kind === 'all' ? '' : '?' + new URLSearchParams({ kind })
  const query = new URLSearchParams({ org: slug, document: 'true' })
  if (kind !== 'all') query.set('kind', kind)
  return { to: base + filter, document: { kind: 'catalog_screen', endpoint: '/api/dashboard/catalog?' + query } }
}

export function catalogMenuLink(slug: string, locationId?: string | null, sectionId?: string, field?: string, noun: 'section' | 'collection' = 'section'): DashboardDocumentLink {
  const base = `/dashboard/${encodeURIComponent(slug)}/products/menu`
  const web = new URLSearchParams()
  if (sectionId && noun === 'section') web.set('kind', 'dish')
  if (locationId) web.set('location_id', locationId)
  const query = new URLSearchParams({ org: slug, document: 'true', view: sectionId ? 'section' : 'menu' })
  if (locationId) query.set('location_id', locationId)
  if (sectionId) query.set('section_id', sectionId)
  if (sectionId && noun === 'collection') query.set('section_kind', 'collection')
  if (field) query.set('field', field)
  const path = sectionId ? `/${encodeURIComponent(sectionId)}` : ''
  return { to: base + path + (field ? '/' + field : '') + (web.size ? '?' + web : ''),
    document: { kind: 'catalog_screen', endpoint: '/api/dashboard/catalog?' + query },
  }
}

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

/** One screen of a stay listing's editor: the list or leaf under its product, read as a catalog document. */
export function listingScreenEndpoint(slug: string, productId: string, screen: string, locationId?: string | null) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'listing', product_id: productId, screen, ...(locationId ? { location_id: locationId } : {}) })
}

/** A small form of one reservation: its dates, guest, private note, a payment recorded or a refund sent; a change form's window starts at `from`. */
export function bookingScreenEndpoint(slug: string, bookingId: string, leaf: string, query: Record<string, unknown> = {}) {
  const scope: Record<string, string> = Object.fromEntries(['payment', 'back', 'from'].flatMap(key => typeof query[key] === 'string' ? [[key, query[key] as string]] : []))
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'booking', booking: bookingId, leaf, ...scope })
}

/** A purchase the business received (a payment's page): its detail, or one of its small forms. */
export function purchaseScreenEndpoint(slug: string, paymentId: string, leaf: string, query: Record<string, string> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'purchase', booking: paymentId, leaf, ...query })
}

/** The form that creates a product, for the kind, location and collection the catalog named. */
export function productCreateEndpoint(slug: string, query: Record<string, string | undefined>) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'product_create', ...Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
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

/** The guided setup of a first home, one form in steps. */
export function stayHomeSetupEndpoint(slug: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'stay_setup' })
}

/** A website settings screen: the list or leaf under Website, read as a catalog document. */
export function websiteScreenEndpoint(slug: string, screen: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'website', screen })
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

/** The Connections list, filtered to one plan (`all` shows every row). */
export function integrationsListEndpoint(slug: string, plan = 'all') {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'integrations', plan })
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

export type LocationLeaf = 'index' | 'new' | 'overview' | 'settings' | 'status' | 'name' | 'description' | 'contact' | 'address' | 'photos' | 'hours' | 'exceptions' | 'exception' | `hours/${string}`
export function locationsScreenEndpoint(slug: string, leaf: LocationLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'locations', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type ContentLeaf = 'qa' | 'qa-record' | 'reviews' | 'review' | 'careers' | 'career' | 'categories' | 'category' | 'posts' | 'post' | 'blog' | 'article' | 'newsletter' | 'questions' | 'question' | 'questions-copy' | 'pages' | 'page' | 'section' | 'record'
export function contentScreenEndpoint(slug: string, leaf: ContentLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'content', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type BillingLeaf = 'index' | 'upgrade' | 'change' | 'strategy' | 'managed-ads'
export function billingScreenEndpoint(slug: string, leaf: BillingLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'billing', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}
