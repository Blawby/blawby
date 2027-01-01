import { z } from 'zod/mini'
import './zod'
import { uploadLimit } from './catalog-screen'

const signerSchema = z.object({ key: z.string(), name: z.string(), role: z.enum(['guest', 'host']) })
const fieldSchema = z.object({ signer_key: z.string(), kind: z.enum(['signature', 'date']), page: z.int().check(z.positive()), x: z.number(), y: z.number(), width: z.number().check(z.positive()), height: z.number().check(z.positive()) })
export type AgreementPlacedField = z.infer<typeof fieldSchema>
const agreementSchema = z.object({
  label: z.string(), document_id: z.string(), timezone: z.string(), source: z.enum(['listing', 'booking']), file_name: z.string(), url: z.string(), signed_url: z.nullable(z.string()),
  status: z.enum(['stored', 'signing', 'signed']), completed_at: z.nullable(z.string()),
  signers: z.array(z.extend(signerSchema, { signed_at: z.nullable(z.string()), signed_name: z.nullable(z.string()) })),
  fields: z.array(fieldSchema), viewer_signer_key: z.nullable(z.string()), can_sign: z.boolean(), can_manage: z.boolean(),
})
const sizeSchema = z.object({ width: z.number().check(z.positive()), height: z.number().check(z.positive()) })

/**
 * The two PDF screens of a booking's agreement: the business preparing a document for signing, and a signer reviewing and signing it.
 * Every word is served in `labels`; a label with a `{name}` in it is filled by the screen.
 * When there is nothing to sign, the signing document has an `agreement_nothing_to_sign` label and no `sign` payload.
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
  ...uploadLimit,
  endpoints: z.object({ generate: z.string(), send: z.string(), sign: z.string(), store: z.string() }),
  lease_upload: z.optional(z.object({ path: z.string(), next_to: z.string(), max_files: z.int().check(z.positive()), version: z.int().check(z.positive()), limit_note: z.string() })),
  lease_fields: z.optional(z.object({ packet_path: z.nullable(z.string()), file_name: z.nullable(z.string()), summary_to: z.string(), version: z.int().check(z.positive()) })),
  prepare: z.optional(z.object({
    signers: z.array(signerSchema), template: z.boolean(),
    term: z.array(z.object({ label: z.string(), value: z.string(), detail: z.nullable(z.string()) })),
    deposit: z.nullable(z.object({ label: z.string(), line: z.string(), to: z.string() })),
    field_sizes: z.object({ signature: sizeSchema, date: sizeSchema }),
  })),
  sign: z.optional(z.object({
    agreement: agreementSchema,
    default_name: z.string(),
  })),
  /** The document, for a signer to read when it is not yet theirs to sign. */
  document_url: z.optional(z.string()),
})
export type AgreementScreen = z.infer<typeof agreementScreenSchema>
