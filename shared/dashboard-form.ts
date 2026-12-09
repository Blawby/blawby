import { z } from 'zod'
import { dashboardPresentationSchema } from './dashboard-presentation'

const formBodySchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()]))
const dashboardFormFieldSchema = z.object({
  key: z.string(), label: z.string(), value: z.string(), kind: z.enum(['text', 'textarea', 'toggle', 'select', 'date', 'time', 'url', 'email', 'checkboxes']),
  optional: z.boolean(), max_length: z.number().int().positive().optional(), trim: z.literal(true).optional(),
  empty_as_null: z.literal(true).optional(), placeholder: z.string().optional(),
  /** A date field's today: the day it is where its dates are, by the server's clock. */
  today: z.string().optional(),
  /** A select sends the chosen `body`; checkboxes send the chosen values as a list and describe each choice. */
  choices: z.array(z.object({ value: z.string(), label: z.string(), body: formBodySchema.optional(), description: z.string().optional() })).optional(),
  visible_when: z.array(z.object({ field: z.string(), values: z.array(z.string()).min(1) })).optional(),
  /** `list` sends the checked values as an array; `entry` adds this field's value to an object under `key`, named `entry`. */
  submit: z.object({ key: z.string(), format: z.enum(['text', 'local_end_of_day', 'list', 'entry']), entry: z.string().optional() }).optional(),
}).refine(field => field.kind !== 'date' || field.today !== undefined, { path: ['today'], message: 'A date field names its today' })
export type DashboardFormField = z.infer<typeof dashboardFormFieldSchema>

/**
 * One form document for every dashboard screen that edits a record: its fields, the request the server wants
 * and, when the response names a record, the read that proves it saved. Web, iOS and Android render it alike.
 */
export const dashboardFormSchema = z.object({
  title: z.string(), fields: z.array(dashboardFormFieldSchema), presentation: dashboardPresentationSchema,
  rows: z.array(z.object({ id: z.string(), label: z.string() })).max(1), save_label: z.string(), cancel_label: z.string(),
  /** The words under a required field left empty. */
  required_label: z.string(),
  form: z.object({
    path: z.string().startsWith('/api/'), method: z.enum(['POST', 'PATCH', 'PUT']), return_to: z.string().startsWith('/dashboard/'),
    /**
     * The response key holding the saved record, and the path it is read back from before the form closes. Flat, as the task form released
     * iOS 1.9.4–1.9.5 decode from their bundled dashboard names them.
     */
    record_key: z.string().optional(), readback_path_template: z.string().startsWith('/api/').refine(path => path.includes('{record_id}')).optional(),
    /** Body keys name a path: `schedule.trigger` sends `{ schedule: { trigger } }`. */
    body: formBodySchema, idempotency_key: z.string().optional(), error: z.string(), success: z.string().optional(),
    /** Removes the saved record after a second press, which shows `description`. */
    delete: z.object({ label: z.string(), description: z.string(), path: z.string().startsWith('/api/'), body: formBodySchema }).optional(),
  }).refine(form => (form.record_key === undefined) === (form.readback_path_template === undefined), { path: ['record_key'], message: 'A saved record is named with the path it is read back from' }),
})
export type DashboardForm = z.infer<typeof dashboardFormSchema>
