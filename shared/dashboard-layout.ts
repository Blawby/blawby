import { z } from 'zod/mini'
import './zod'
import { dashboardDocumentReferenceSchema, dashboardPresentationSchema } from './dashboard-presentation-contract'

const length = z.number().check(z.nonnegative())
const ink = z.enum(['background', 'card', 'text', 'secondary', 'border', 'accent', 'error'])
const alignment = z.enum(['start', 'center', 'end', 'stretch'])

export const dashboardLayoutStyleSchema = z.strictObject({
  gap: z.optional(length), padding_x: z.optional(length), padding_y: z.optional(length),
  align: z.optional(alignment), justify: z.optional(z.enum(['start', 'center', 'end', 'between'])),
  fill_width: z.optional(z.boolean()), grow: z.optional(z.boolean()), wrap: z.optional(z.boolean()),
  /** A row wider than its place scrolls sideways, as Airbnb's filter chips do, rather than wrapping. */
  scroll_x: z.optional(z.boolean()),
  width: z.optional(length), height: z.optional(length), min_height: z.optional(length), max_width: z.optional(length),
  radius: z.optional(length), border_width: z.optional(length), border_color: z.optional(ink),
  background: z.optional(ink), foreground: z.optional(ink),
  shadow: z.optional(z.object({ blur: length, offset_y: z.number(), opacity: z.number().check(z.gte(0)).check(z.lte(1)) })),
  font_family: z.optional(z.enum(['Poppins', 'Jost'])), font_size: z.optional(length), font_weight: z.optional(z.int().check(z.gte(100)).check(z.lte(900))),
  line_height: z.optional(length), text_align: z.optional(z.enum(['start', 'center', 'end'])),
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
const scalar = z.union([z.string(), z.boolean(), z.int()])
export interface ExpectedFields { [key: string]: string | number | boolean | ExpectedFields }
const expectedFields: z.ZodMiniType<ExpectedFields> = z.record(z.string().check(z.minLength(1)), z.union([scalar, z.lazy(() => expectedFields)])).check(z.refine(fields => Object.keys(fields).length > 0))

const layoutAction = z.discriminatedUnion('kind', [
  routeAction,
  z.object({ kind: z.literal('submit'), method: z.enum(['POST', 'PATCH']), endpoint: z.string().check(z.startsWith('/api/')), body: z.record(z.string(), scalar), expect: expectedFields,
    /** What a refused or unconfirmed change says on the item it was made from, until that item is acted on again or the reader dismisses it:
     * its title over the server's reason, or over `unconfirmed` when the response does not carry the change. */
    failure: z.object({ title: z.string(), unconfirmed: z.string(), dismiss: z.string() }) }),
  z.object({ kind: z.literal('append'), document: dashboardDocumentReferenceSchema, list_id: z.string(), control_id: z.string() }), z.object({ kind: z.literal('dismiss_notification_offer') }), z.object({ kind: z.literal('refresh') }),
])
export type DashboardLayoutAction = z.infer<typeof layoutAction>

const nodeFields = z.strictObject({
  id: z.string().check(z.minLength(1)), kind: z.enum(['row', 'column', 'grid', 'text', 'image', 'icon', 'divider', 'spacer', 'menu', 'preview', 'search', 'toggle']),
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
  children: z.optional(z.lazy(() => z.array(dashboardLayoutNodeSchema))),
}).check(z.refine(node => node.kind !== 'toggle' || Boolean(node.accessibility_label), { message: 'A toggle needs an accessibility_label', path: ['accessibility_label'] }))
export const dashboardLayoutSchema = z.strictObject({
  styles: z.record(z.string(), dashboardLayoutStyleSchema), header: dashboardLayoutNodeSchema, body: dashboardLayoutNodeSchema,
})
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>

export const layoutScreenSchema = z.object({ title: z.string(), auto_open: z.optional(z.string().check(z.startsWith('/dashboard/'))), dismiss_label: z.optional(z.string()), header_dismiss: z.optional(z.literal(true)), presentation: dashboardPresentationSchema, layout: dashboardLayoutSchema, refresh_control: z.optional(dashboardLayoutNodeSchema), refresh_interval_seconds: z.optional(z.int().check(z.positive())) })
export type LayoutScreen = z.infer<typeof layoutScreenSchema>

/** A layout screen response: the screen, the reader's unread state when it has one, and the session it was read for. */
export const layoutDocumentSchema = z.object({ screen: layoutScreenSchema, has_unread: z.optional(z.boolean()), session_id: z.optional(z.string().check(z.minLength(1))) })
export type LayoutDocument = z.infer<typeof layoutDocumentSchema>
type Append = Extract<DashboardLayoutAction, { kind: 'append' }>

/** Whether a submit's response carries every field its action expects. */
export function matchesExpectedFields(value: unknown, expected: ExpectedFields): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(expected).every(([key, field]) => Object.hasOwn(value, key) &&
    (typeof field === 'object' ? matchesExpectedFields((value as Record<string, unknown>)[key], field) : (value as Record<string, unknown>)[key] === field))
}

function findNode(root: DashboardLayoutNode, id: string): DashboardLayoutNode | undefined {
  if (root.id === id) return root
  for (const child of root.children ?? []) {
    const match = findNode(child, id)
    if (match) return match
  }
}

/** The list's next page, when the screen offers one. */
export function nextLayoutPage(root: DashboardLayoutNode): Append | undefined {
  if (root.action?.kind === 'append') return root.action
  for (const child of root.children ?? []) {
    const action = nextLayoutPage(child)
    if (action) return action
  }
}

function replaceNode(node: DashboardLayoutNode, id: string, replacement?: DashboardLayoutNode): DashboardLayoutNode {
  if (!node.children) return node
  return { ...node, children: node.children.flatMap(child => child.id === id ? (replacement ? [replacement] : []) : [replaceNode(child, id, replacement)]) }
}

/** The first page with the next page's rows appended to its list and its paging control replaced. */
export function appendLayoutPage(first: LayoutDocument, next: LayoutDocument, action: Append): LayoutDocument {
  const body = first.screen.layout.body
  const list = findNode(body, action.list_id)
  const following = next.screen.layout.body
  const extra = findNode(following, action.list_id)
  if (!list?.children || !extra?.children) throw new Error('The server returned an incomplete list page')
  const ids = new Set(list.children.map(child => child.id))
  if (extra.children.some(child => ids.has(child.id))) throw new Error('The list changed while loading. Refresh to read its current order.')
  const merged = { ...list, children: [...list.children, ...extra.children] }
  const combined = body.id === action.list_id ? merged : replaceNode(body, action.list_id, merged)
  return { ...next, screen: { ...first.screen, layout: { ...first.screen.layout, body: replaceNode(combined, action.control_id, findNode(following, action.control_id)) } } }
}
