import { z } from 'zod'
import { dashboardDocumentReferenceSchema, dashboardPresentationSchema } from './dashboard-presentation'

const length = z.number().finite().nonnegative()
const ink = z.enum(['background', 'card', 'text', 'secondary', 'border', 'accent', 'error'])
const alignment = z.enum(['start', 'center', 'end', 'stretch'])

export const dashboardLayoutStyleSchema = z.object({
  gap: length.optional(), padding_x: length.optional(), padding_y: length.optional(),
  align: alignment.optional(), justify: z.enum(['start', 'center', 'end', 'between']).optional(),
  fill_width: z.boolean().optional(), grow: z.boolean().optional(), wrap: z.boolean().optional(),
  /** A row wider than its place scrolls sideways, as Airbnb's filter chips do, rather than wrapping. */
  scroll_x: z.boolean().optional(),
  width: length.optional(), height: length.optional(), min_height: length.optional(), max_width: length.optional(),
  radius: length.optional(), border_width: length.optional(), border_color: ink.optional(),
  background: ink.optional(), foreground: ink.optional(),
  shadow: z.object({ blur: length, offset_y: z.number(), opacity: z.number().min(0).max(1) }).optional(),
  font_family: z.enum(['Poppins', 'Jost']).optional(), font_size: length.optional(), font_weight: z.number().int().min(100).max(900).optional(),
  line_height: length.optional(), text_align: z.enum(['start', 'center', 'end']).optional(),
  preview_viewport_width: z.number().positive().optional(),
  image_ratio: z.number().positive().optional(), image_fit: z.enum(['cover', 'contain']).optional(),
  min_column_width: length.optional(), max_column_width: length.optional(), single_column_below: length.optional(),
  /** Drawn over its parent's corner rather than in its flow, as a channel's mark on an avatar. */
  overlay: z.enum(['bottom_end', 'top_end']).optional(),
}).strict()
export type DashboardLayoutStyle = z.infer<typeof dashboardLayoutStyleSchema>

const routeAction = z.object({ kind: z.literal('route'), to: z.string(), document: dashboardDocumentReferenceSchema.optional(),
  native: z.string().optional(), query: z.record(z.string(), z.string()).optional(), draft: z.string().optional(),
  context: z.union([
    z.object({ homes: z.array(z.object({ product_id: z.string(), timezone: z.string(), currency: z.string() }).passthrough()) }),
    z.object({ website_address: z.string().url() }),
  ]).optional(),
  presentation: z.enum(['page', 'dialog', 'external']), replace: z.boolean().optional(),
  return_to: z.string().startsWith('/dashboard/').optional() })
const scalar = z.union([z.string(), z.boolean(), z.number().int().safe()])
export interface ExpectedFields { [key: string]: string | number | boolean | ExpectedFields }
const expectedFields: z.ZodType<ExpectedFields> = z.record(z.string().min(1), z.union([scalar, z.lazy(() => expectedFields)]))
  .refine(fields => Object.keys(fields).length > 0)

const layoutAction = z.discriminatedUnion('kind', [
  routeAction,
  z.object({ kind: z.literal('submit'), method: z.enum(['POST', 'PATCH']), endpoint: z.string().startsWith('/api/'), body: z.record(z.string(), scalar), expect: expectedFields,
    /** What a refused or unconfirmed change says on the item it was made from, until that item is acted on again or the reader dismisses it:
     * its title over the server's reason, or over `unconfirmed` when the response does not carry the change. */
    failure: z.object({ title: z.string(), unconfirmed: z.string(), dismiss: z.string() }) }),
  z.object({ kind: z.literal('append'), document: dashboardDocumentReferenceSchema, list_id: z.string(), control_id: z.string() }), z.object({ kind: z.literal('dismiss_notification_offer') }),
])
export type DashboardLayoutAction = z.infer<typeof layoutAction>

const nodeFields = z.object({
  id: z.string().min(1), kind: z.enum(['row', 'column', 'grid', 'text', 'image', 'icon', 'divider', 'spacer', 'menu', 'preview', 'search', 'toggle']),
  style: z.string().optional(), text: z.string().optional(), url: z.string().optional(), icon: z.string().optional(), symbol: z.string().optional(),
  accessibility_label: z.string().optional(), role: z.enum(['heading', 'tab', 'tablist', 'status', 'alert', 'list', 'listitem']).optional(),
  input_key: z.string().optional(), selected: z.boolean().optional(), action: layoutAction.optional(),
  condition: z.enum(['device_offer', 'device_detail', 'device_error']).optional(),
  binding: z.enum(['device_detail', 'device_error', 'device_actions', 'suggested_replies']).optional(),
  options: z.array(z.object({ label: z.string(), icon: z.string(), symbol: z.string(), action: layoutAction })).optional(),
}).strict()
export type DashboardLayoutNode = z.infer<typeof nodeFields> & { children?: DashboardLayoutNode[] }
/** A toggle is a control with no visible text of its own, so the document names it. */
export const dashboardLayoutNodeSchema: z.ZodType<DashboardLayoutNode> = nodeFields.extend({
  children: z.lazy(() => z.array(dashboardLayoutNodeSchema)).optional(),
}).refine(node => node.kind !== 'toggle' || Boolean(node.accessibility_label), { message: 'A toggle needs an accessibility_label', path: ['accessibility_label'] })
export const dashboardLayoutSchema = z.object({
  styles: z.record(z.string(), dashboardLayoutStyleSchema), header: dashboardLayoutNodeSchema, body: dashboardLayoutNodeSchema,
}).strict()
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>

export const layoutScreenSchema = z.object({ title: z.string(), auto_open: z.string().startsWith('/dashboard/').optional(), dismiss_label: z.string().optional(), presentation: dashboardPresentationSchema, layout: dashboardLayoutSchema, refresh_interval_seconds: z.number().int().positive().optional() })
export type LayoutScreen = z.infer<typeof layoutScreenSchema>

/** A layout screen response: the screen, the reader's unread state when it has one, and the session it was read for. */
export const layoutDocumentSchema = z.object({ screen: layoutScreenSchema, has_unread: z.boolean().optional(), session_id: z.string().min(1).optional() })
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
