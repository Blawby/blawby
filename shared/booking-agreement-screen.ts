import { z } from 'zod'

const signerSchema = z.object({ key: z.string(), name: z.string(), role: z.enum(['guest', 'host']) })
const fieldSchema = z.object({ signer_key: z.string(), kind: z.enum(['signature', 'date']), page: z.number().int().positive(), x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
export type AgreementPlacedField = z.infer<typeof fieldSchema>
const agreementSchema = z.object({
  label: z.string(), document_id: z.string(), source: z.enum(['listing', 'booking']), file_name: z.string(), url: z.string(), signed_url: z.string().nullable(),
  status: z.enum(['stored', 'signing', 'signed']), completed_at: z.string().nullable(),
  signers: z.array(signerSchema.extend({ signed_at: z.string().nullable(), signed_name: z.string().nullable() })),
  fields: z.array(fieldSchema), viewer_signer_key: z.string().nullable(), can_sign: z.boolean(), can_manage: z.boolean(),
})
const sizeSchema = z.object({ width: z.number().positive(), height: z.number().positive() })

/**
 * The two PDF screens of a booking's agreement: the business preparing a document for signing, and a signer reviewing and signing it.
 * Every word is served in `labels`; a label with a `{name}` in it is filled by the screen.
 */
export const agreementScreenSchema = z.object({
  mode: z.enum(['prepare', 'sign']),
  /** Opening a prepare screen to keep a copy already signed, not to send a document. */
  intent: z.enum(['send', 'store']),
  title: z.string(),
  locale: z.string(),
  back_to: z.string(),
  labels: z.record(z.string(), z.string()),
  /** The largest PDF the server takes. */
  max_bytes: z.number().int().positive(),
  endpoints: z.object({ generate: z.string(), send: z.string(), sign: z.string(), store: z.string() }),
  prepare: z.object({
    signers: z.array(signerSchema), template: z.boolean(),
    term: z.array(z.object({ label: z.string(), value: z.string(), detail: z.string().nullable() })),
    deposit: z.object({ label: z.string(), line: z.string(), to: z.string() }).nullable(),
    field_sizes: z.object({ signature: sizeSchema, date: sizeSchema }),
  }).optional(),
  sign: z.object({
    agreement: agreementSchema,
    default_name: z.string(),
  }).optional(),
})
export type AgreementScreen = z.infer<typeof agreementScreenSchema>

export function agreementScreenEndpoint(slug: string, bookingId: string, mode: AgreementScreen['mode'], intent?: unknown) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'agreement', booking: bookingId, mode, ...(intent === 'store' ? { intent } : {}) })
}
