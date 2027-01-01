import { z } from 'zod/mini'
import './zod'
import { uploadLimit } from './catalog-screen'
import { AGREEMENT_FIELD_KINDS } from './agreements'

export const LEASE_NOTE_LIMIT = 1000

const signerSchema = z.object({ key: z.string(), name: z.string(), role: z.enum(['guest', 'host']), email: z.optional(z.string()) })
const fieldSchema = z.object({ signer_key: z.string(), kind: z.enum(AGREEMENT_FIELD_KINDS), page: z.int().check(z.positive()), x: z.number(), y: z.number(), width: z.number().check(z.positive()), height: z.number().check(z.positive()) })
export type AgreementPlacedField = z.infer<typeof fieldSchema>
const agreementSchema = z.object({
  label: z.string(), document_id: z.string(), timezone: z.string(), source: z.enum(['listing', 'booking']), file_name: z.string(), url: z.string(), signed_url: z.nullable(z.string()),
  status: z.enum(['stored', 'signing', 'signed']), completed_at: z.nullable(z.string()),
  signers: z.array(z.extend(signerSchema, { signed_at: z.nullable(z.string()), signed_name: z.nullable(z.string()), initials: z.optional(z.string()) })),
  fields: z.array(fieldSchema), viewer_signer_key: z.nullable(z.string()), can_sign: z.boolean(), can_manage: z.boolean(),
})
const sizeSchema = z.object({ width: z.number().check(z.positive()), height: z.number().check(z.positive()) })

/**
 * The two PDF screens of a booking's agreement: the business preparing a document for signing, and a signer reviewing and signing it.
 * Every word is served in `labels`; a label with a `{name}` in it is filled by the screen.
 * The sign payload also lets an invited guest review a document while others sign or after it is complete.
 */
export const agreementScreenSchema = z.object({
  mode: z.enum(['prepare', 'sign']),
  /** Opening a prepare screen to keep a copy already signed, not to send a document. */
  intent: z.enum(['send', 'store']),
  title: z.string(),
  locale: z.string(),
  back_to: z.string(),
  on_signed_to: z.optional(z.string()),
  labels: z.record(z.string(), z.string()),
  /** The largest PDF the server takes. */
  ...uploadLimit,
  endpoints: z.object({ generate: z.string(), send: z.string(), sign: z.string(), store: z.string() }),
  prepare: z.optional(z.object({
    signers: z.array(signerSchema), template: z.boolean(),
    term: z.array(z.object({ label: z.string(), value: z.string(), detail: z.nullable(z.string()) })),
    deposit: z.nullable(z.object({ label: z.string(), line: z.string(), to: z.string() })),
    field_sizes: z.partialRecord(z.enum(AGREEMENT_FIELD_KINDS), sizeSchema),
    request: z.optional(z.object({
      after_send_to: z.string(), personal_note: z.string(), email_signed_copy: z.boolean(), preview_subject: z.string(),
      preview_intro: z.string(), preview_action: z.string(), terms: z.string(), max_note_length: z.number(),
    })),
  })),
  sign: z.optional(z.object({
    agreement: agreementSchema,
    default_name: z.string(),
    status_line: z.optional(z.string()),
    /** Saving the signed document. */
    download: z.optional(z.object({ label: z.string(), url: z.string() })),
  })),
})
export type AgreementScreen = z.infer<typeof agreementScreenSchema>
