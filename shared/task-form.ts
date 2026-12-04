import { z } from 'zod'
import { dashboardPresentationSchema, type DashboardDocumentReference } from './dashboard-presentation'

const formBodySchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()]))
const taskFormFieldSchema = z.object({
  key: z.string(), label: z.string(), value: z.string(), kind: z.enum(['text', 'textarea', 'toggle', 'select', 'date']),
  optional: z.boolean(), max_length: z.number().int().positive().optional(), trim: z.literal(true).optional(),
  empty_as_null: z.literal(true).optional(), placeholder: z.string().optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string(), body: formBodySchema })).optional(),
  visible_when: z.array(z.object({ field: z.string(), values: z.array(z.string()).min(1) })).optional(),
  submit: z.object({ key: z.string(), format: z.enum(['text', 'local_end_of_day']) }).optional(),
})
export type TaskFormField = z.infer<typeof taskFormFieldSchema>

export const taskFormSchema = z.object({
  title: z.string(), fields: z.array(taskFormFieldSchema), presentation: dashboardPresentationSchema,
  rows: z.array(z.object({ id: z.string(), label: z.string() })).max(1), save_label: z.string(), cancel_label: z.string(),
  form: z.object({
    path: z.string().startsWith('/api/'), method: z.literal('POST'), return_to: z.string().startsWith('/dashboard/'),
    record_key: z.literal('task'), readback_path_template: z.string().startsWith('/api/').refine(path => path.includes('{record_id}')),
    body: formBodySchema, idempotency_key: z.literal('idempotency_key'), error: z.string(), success: z.string().optional(),
  }),
})
export type TaskForm = z.infer<typeof taskFormSchema>

export const taskCollectionPath = (organizationId: string) => `/api/organizations/${encodeURIComponent(organizationId)}/tasks`

export function taskFormReference(organizationId: string, range: 'today' | 'upcoming', sourceMessageId?: string): DashboardDocumentReference {
  const query = new URLSearchParams({ range })
  if (sourceMessageId) query.set('source_message_id', sourceMessageId)
  return { kind: 'catalog_screen', endpoint: taskCollectionPath(organizationId) + '/form?' + query }
}

export function taskFormReturnPath(slug: string, range: 'today' | 'upcoming') {
  return `/dashboard/${encodeURIComponent(slug)}${range === 'upcoming' ? '?range=upcoming' : ''}`
}
