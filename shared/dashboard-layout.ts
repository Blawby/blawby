import { z } from 'zod'
import { dashboardDocumentReferenceSchema, dashboardPresentationSchema } from './dashboard-presentation'

const length = z.number().finite().nonnegative()
const ink = z.enum(['background', 'card', 'text', 'secondary', 'border', 'accent', 'error'])
const alignment = z.enum(['start', 'center', 'end', 'stretch'])

export const dashboardLayoutStyleSchema = z.object({
  gap: length.optional(), padding_x: length.optional(), padding_y: length.optional(),
  align: alignment.optional(), justify: z.enum(['start', 'center', 'end', 'between']).optional(),
  fill_width: z.boolean().optional(), grow: z.boolean().optional(), wrap: z.boolean().optional(),
  width: length.optional(), height: length.optional(), min_height: length.optional(), max_width: length.optional(),
  radius: length.optional(), border_width: length.optional(), border_color: ink.optional(),
  background: ink.optional(), foreground: ink.optional(),
  shadow: z.object({ blur: length, offset_y: z.number(), opacity: z.number().min(0).max(1) }).optional(),
  font_family: z.enum(['Poppins', 'Jost']).optional(), font_size: length.optional(), font_weight: z.number().int().min(100).max(900).optional(),
  line_height: length.optional(), text_align: z.enum(['start', 'center', 'end']).optional(),
  preview_viewport_width: z.number().positive().optional(),
  image_ratio: z.number().positive().optional(), image_fit: z.enum(['cover', 'contain']).optional(),
  min_column_width: length.optional(), max_column_width: length.optional(), single_column_below: length.optional(),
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
  z.object({ kind: z.literal('submit'), method: z.enum(['POST', 'PATCH']), endpoint: z.string().startsWith('/api/'), body: z.record(z.string(), scalar), expect: expectedFields }),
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
export const dashboardLayoutNodeSchema: z.ZodType<DashboardLayoutNode> = nodeFields.extend({
  children: z.lazy(() => z.array(dashboardLayoutNodeSchema)).optional(),
})
export const dashboardLayoutSchema = z.object({
  styles: z.record(z.string(), dashboardLayoutStyleSchema), header: dashboardLayoutNodeSchema, body: dashboardLayoutNodeSchema,
}).strict()
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>

export const layoutScreenSchema = z.object({ title: z.string(), auto_open: z.string().startsWith('/dashboard/').optional(), dismiss_label: z.string().optional(), presentation: dashboardPresentationSchema, layout: dashboardLayoutSchema, refresh_interval_seconds: z.number().int().positive().optional() })
export type LayoutScreen = z.infer<typeof layoutScreenSchema>
