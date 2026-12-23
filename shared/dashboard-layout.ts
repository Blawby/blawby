import { z } from 'zod/mini'
import './zod'
import { dashboardDocumentReferenceSchema, dashboardPresentationSchema, dashboardReadAheadSchema } from './dashboard-presentation-contract'

/** A dashboard path of one workspace: `/dashboard/` and segments, none empty, `.` or `..`, and an optional query. */
const isDashboardPath = (path: string) => /^\/dashboard\/[^?#]+(?:\?[^#]*)?$/.test(path) && path.split('?')[0]!.split('/').slice(2).every(segment => segment !== '' && segment !== '.' && segment !== '..')

/** A screen's Back to `path`, which must be in the workspace `slug`'s own dashboard: a document never sends its reader to another workspace. */
export function dashboardBackTo(slug: string, path: string) {
  const root = '/dashboard/' + encodeURIComponent(slug)
  if (!isDashboardPath(path) || path !== root && !path.startsWith(root + '/') && !path.startsWith(root + '?')) throw new Error(`Back to ${path} is not in the workspace ${slug}`)
  return path
}

const length = z.number().check(z.nonnegative())
const ink = z.enum(['background', 'card', 'text', 'secondary', 'border', 'accent', 'success_accent', 'error'])
const alignment = z.enum(['start', 'center', 'end', 'stretch'])

export const dashboardLayoutStyleSchema = z.strictObject({
  gap: z.optional(length), padding_x: z.optional(length), padding_y: z.optional(length),
  align: z.optional(alignment), justify: z.optional(z.enum(['start', 'center', 'end', 'between'])),
  fill_width: z.optional(z.boolean()), grow: z.optional(z.boolean()), shrink: z.optional(z.boolean()), wrap: z.optional(z.boolean()),
  /** A row wider than its place scrolls sideways, as Airbnb's filter chips do, rather than wrapping. */
  scroll_x: z.optional(z.boolean()),
  width: z.optional(length), height: z.optional(length), min_height: z.optional(length), max_width: z.optional(length),
  radius: z.optional(length), border_width: z.optional(length), border_color: z.optional(ink),
  background: z.optional(ink), foreground: z.optional(ink),
  shadow: z.optional(z.object({ blur: length, offset_y: z.number(), opacity: z.number().check(z.gte(0)).check(z.lte(1)) })),
  font_family: z.optional(z.enum(['Poppins', 'Jost'])), font_size: z.optional(length), font_weight: z.optional(z.int().check(z.gte(100)).check(z.lte(900))),
  line_height: z.optional(length), max_lines: z.optional(z.int().check(z.positive())), text_align: z.optional(z.enum(['start', 'center', 'end'])),
  /** The text's size from the pane width, where a phone's is smaller. */
  from_lg: z.optional(z.strictObject({ font_size: length, line_height: length })),
  preview_viewport_width: z.optional(z.number().check(z.positive())),
  image_ratio: z.optional(z.number().check(z.positive())), image_fit: z.optional(z.enum(['cover', 'contain'])),
  min_column_width: z.optional(length), max_column_width: z.optional(length), single_column_below: z.optional(length),
  /** Drawn over its parent's corner rather than in its flow, as a channel's mark on an avatar. */
  overlay: z.optional(z.enum(['bottom_end', 'top_end'])),
})
export type DashboardLayoutStyle = z.infer<typeof dashboardLayoutStyleSchema>

const routeAction = z.object({ kind: z.literal('route'), to: z.string(), document: z.optional(dashboardDocumentReferenceSchema),
  native: z.optional(z.string()), query: z.optional(z.record(z.string(), z.string())), draft: z.optional(z.string()),
  context: z.optional(z.union([
    z.object({ homes: z.array(z.looseObject({ product_id: z.string(), timezone: z.string(), currency: z.string() })) }),
    z.object({ website_address: z.url() }),
  ])),
  presentation: z.enum(['page', 'dialog', 'external']), replace: z.optional(z.boolean()),
  return_to: z.optional(z.string().check(z.startsWith('/dashboard/'))) })
  // A dialog is a form drawn over its screen: its document is a form's, never a layout.
  .check(z.refine(action => action.presentation !== 'dialog' || action.document?.kind !== 'layout', { message: 'A dialog opens a form document, not a layout' }))
const scalar = z.union([z.string(), z.boolean(), z.int()])
export interface ExpectedFields { [key: string]: string | number | boolean | ExpectedFields }
const expectedFields: z.ZodMiniType<ExpectedFields> = z.record(z.string().check(z.minLength(1)), z.union([scalar, z.lazy(() => expectedFields)])).check(z.refine(fields => Object.keys(fields).length > 0))

const layoutAction = z.discriminatedUnion('kind', [
  routeAction,
  z.object({ kind: z.literal('submit'), method: z.enum(['POST', 'PATCH']), endpoint: z.string().check(z.startsWith('/api/')), body: z.record(z.string(), scalar), expect: expectedFields,
    /** What a refused or unconfirmed change says on the item it was made from, until that item is acted on again or the reader dismisses it:
     * its title over the server's reason, or over `unconfirmed` when the response does not carry the change. */
    failure: z.object({ title: z.string(), unconfirmed: z.string(), dismiss: z.string() }) }),
  z.object({ kind: z.literal('append'), document: dashboardDocumentReferenceSchema, list_id: z.string(), control_id: z.string() }), z.object({ kind: z.literal('dismiss_notification_offer') }),
])
export type DashboardLayoutAction = z.infer<typeof layoutAction>

const nodeFields = z.strictObject({
  id: z.string().check(z.minLength(1)), kind: z.enum(['row', 'column', 'grid', 'text', 'image', 'icon', 'divider', 'spacer', 'menu', 'preview', 'search', 'toggle']),
  insertions: z.optional(z.array(z.object({ value: z.string(), label: z.string() }))),
  /** A text that is when something was sent, drawn in the reader's device time zone as a message list says it. */
  local_timestamp: z.optional(z.object({ at: z.iso.datetime(), locale: z.string(), words: z.object({ today: z.string(), yesterday: z.string() }) })),
  style: z.optional(z.string()), text: z.optional(z.string()), url: z.optional(z.string()), icon: z.optional(z.string()), symbol: z.optional(z.string()),
  accessibility_label: z.optional(z.string()), role: z.optional(z.enum(['heading', 'tab', 'tablist', 'status', 'alert', 'list', 'listitem'])),
  input_key: z.optional(z.string()), selected: z.optional(z.boolean()), action: z.optional(layoutAction),
  condition: z.optional(z.enum(['device_offer', 'device_detail', 'device_error'])),
  binding: z.optional(z.enum(['device_detail', 'device_error', 'device_actions', 'suggested_replies'])),
  options: z.optional(z.array(z.object({ label: z.string(), icon: z.string(), symbol: z.string(), action: layoutAction }))),
})
export type DashboardLayoutNode = z.infer<typeof nodeFields> & { children?: DashboardLayoutNode[] }
/** A toggle is a control with no visible text of its own, so the document names it. */
export const dashboardLayoutNodeSchema: z.ZodMiniType<DashboardLayoutNode> = z.extend(nodeFields, {
  /** A text's children go on its own line after its words, each in its own style. */
  children: z.optional(z.lazy(() => z.array(dashboardLayoutNodeSchema))),
}).check(z.refine(node => node.kind !== 'toggle' || Boolean(node.accessibility_label), { message: 'A toggle needs an accessibility_label', path: ['accessibility_label'] }))
export const dashboardLayoutSchema = z.strictObject({
  styles: z.record(z.string(), dashboardLayoutStyleSchema), header: dashboardLayoutNodeSchema, body: dashboardLayoutNodeSchema,
})
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>

export const layoutScreenSchema = z.object({ title: z.string(), read_ahead: dashboardReadAheadSchema, auto_open: z.optional(z.string().check(z.startsWith('/dashboard/'))), header_dismiss: z.optional(z.literal(true)),
  /** Below the pane width the sheet is as tall as what it holds, as a catalog screen's `fit_sheet`. */
  fit_sheet: z.optional(z.literal(true)),
  /** The screen's one action, floating at the bottom centre over its content, as Airbnb's Create over its quick replies. */
  floating: z.optional(dashboardLayoutNodeSchema),
  /** From the pane width the screen is a column with this in the rest of the frame, as Airbnb's quick replies beside what to do with them. */
  beside: z.optional(dashboardLayoutNodeSchema),
  /** Where the header's Back goes when it is not the level above, as a list opened from a sheet returns to that sheet: a path in the same workspace's dashboard (`dashboardBackTo`). */
  back_to: z.optional(z.string().check(z.refine(isDashboardPath))), presentation: dashboardPresentationSchema, layout: dashboardLayoutSchema, refresh_interval_seconds: z.optional(z.int().check(z.positive())) })
export type LayoutScreen = z.infer<typeof layoutScreenSchema>

/** A layout screen response: the screen, the reader's unread state and whether work of theirs is overdue or due today when it read them, and the session it was read for. */
export const layoutDocumentSchema = z.object({ screen: layoutScreenSchema, has_unread: z.optional(z.boolean()), has_today_work: z.optional(z.boolean()), session_id: z.optional(z.string().check(z.minLength(1))) })
export type LayoutDocument = z.infer<typeof layoutDocumentSchema>
