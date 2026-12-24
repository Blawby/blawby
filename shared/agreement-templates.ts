import { platformText } from '~/shared/platform-locales'
import { isRecord } from '~/utils/api-clients'
import type { ProductKind } from '~/shared/product-details'

/**
 * A business's own agreement template (#2038): its text, with `{{field}}`
 * placeholders filled from the booking's records when it is sent. Blawby
 * supplies no legal wording. Headings are lines starting `# `; everything else
 * is paragraphs separated by a blank line.
 */
export const AGREEMENT_TEMPLATE_FIELD_GROUPS = {
  guest: ['client_name', 'client_email'],
  booking: ['start_date', 'end_date', 'price', 'payment_schedule', 'deposit', 'cancellation_policy', 'today'],
  listing: ['business_name', 'host_name', 'offering', 'address'],
} as const
export const AGREEMENT_TEMPLATE_FIELDS = [...AGREEMENT_TEMPLATE_FIELD_GROUPS.guest, ...AGREEMENT_TEMPLATE_FIELD_GROUPS.booking, ...AGREEMENT_TEMPLATE_FIELD_GROUPS.listing]
export type AgreementTemplateField = typeof AGREEMENT_TEMPLATE_FIELDS[number]

export const MAX_AGREEMENT_TEMPLATE_LENGTH = 20_000

const COMMON_LABELS: Record<AgreementTemplateField, string> = {
  business_name: 'business_name', client_name: 'hostaway_guest_name', client_email: 'agreement_template_guest_email', host_name: 'offering_setup_host',
  offering: 'listing', address: 'address', start_date: 'start_date', end_date: 'end_date', price: 'price', payment_schedule: 'agreement_template_payment_schedule',
  deposit: 'security_deposit', cancellation_policy: 'cancellation_policy', today: 'agreement_template_today_s_date',
}
const KIND_LABELS: Partial<Record<ProductKind, Partial<Record<AgreementTemplateField, string>>>> = {
  stay: { client_name: 'agreement_template_tenant_name', client_email: 'agreement_template_tenant_email', host_name: 'agreement_template_landlord', offering: 'home', address: 'agreement_template_property_address', start_date: 'agreement_template_move_in_date', end_date: 'agreement_template_move_out_date', price: 'agreement_template_rent_total', payment_schedule: 'agreement_template_monthly_rent' },
  service: { business_name: 'agreement_template_firm_name', client_name: 'message_client_name', client_email: 'agreement_template_client_email', host_name: 'booking_attorney', offering: 'agreement_template_practice_area', address: 'agreement_template_office_address', start_date: 'message_consultation_date', end_date: 'agreement_template_consultation_ends', price: 'agreement_template_fee', deposit: 'agreement_template_retainer_in_trust' },
  experience: { client_name: 'agreement_template_participant_name', client_email: 'agreement_template_participant_email', offering: 'agreement_template_experience', start_date: 'date', end_date: 'ends' },
  table: { client_name: 'hostaway_guest_name', offering: 'reservation_b456e6', start_date: 'date', end_date: 'ends' },
}

export function agreementTemplatePresentation(kind: ProductKind, locale = 'en') {
  return {
    agreement_template_fields: AGREEMENT_TEMPLATE_FIELDS.map(key => ({ key, label: agreementTemplateFieldLabel(kind, key, locale) })),
    agreement_template_max_length: MAX_AGREEMENT_TEMPLATE_LENGTH,
    agreement_template_intro: platformText(locale, kind === 'service' ? 'cms.agreement_template_clients_intro' : 'cms.agreement_template_guests_intro'),
  }
}
export type AgreementTemplateRead = ReturnType<typeof agreementTemplatePresentation> & { agreement_template_text: string | null }
export function isAgreementTemplateRead(value: unknown): value is AgreementTemplateRead {
  return isRecord(value) && (value.agreement_template_text === null || typeof value.agreement_template_text === 'string')
    && typeof value.agreement_template_intro === 'string' && Boolean(value.agreement_template_intro.trim())
    && typeof value.agreement_template_max_length === 'number' && Number.isSafeInteger(value.agreement_template_max_length) && value.agreement_template_max_length > 0
    && Array.isArray(value.agreement_template_fields) && value.agreement_template_fields.length > 0
    && value.agreement_template_fields.every(field => isRecord(field) && AGREEMENT_TEMPLATE_FIELDS.some(key => key === field.key) && typeof field.label === 'string' && Boolean(field.label.trim()))
}

/** The field's name as this kind of business says it. */
export function agreementTemplateFieldLabel(kind: ProductKind, field: AgreementTemplateField, locale = 'en'): string {
  return platformText(locale, `cms.${KIND_LABELS[kind]?.[field] ?? COMMON_LABELS[field]}`)
}

// Anything between double braces is a placeholder; one that names no field is refused, never left in the document.
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g

/** The template's fields, or the first unknown one, which is refused rather than left in the document. */
export function agreementTemplateFields(text: string): { fields: AgreementTemplateField[]; unknown: string | null } {
  const fields = new Set<AgreementTemplateField>()
  for (const [, name] of text.matchAll(PLACEHOLDER)) {
    if (!(AGREEMENT_TEMPLATE_FIELDS as readonly string[]).includes(name!)) return { fields: [...fields], unknown: name! }
    fields.add(name as AgreementTemplateField)
  }
  return { fields: [...fields], unknown: null }
}

export type AgreementTemplateBlock = { type: 'heading' | 'paragraph'; text: string }

/** The filled document as headings and paragraphs; every field it uses must have a value. */
export function fillAgreementTemplate(text: string, values: Partial<Record<AgreementTemplateField, string>>): AgreementTemplateBlock[] {
  const filled = text.replace(PLACEHOLDER, (_, name: AgreementTemplateField) => {
    const value = values[name]
    if (value === undefined) throw new Error(`The template field ${name} has no value`)
    return value
  })
  return filled.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(chunk => chunk.trim()).filter(Boolean).flatMap((chunk): AgreementTemplateBlock[] => {
    const lines = chunk.split('\n')
    if (!lines[0]!.startsWith('# ')) return [{ type: 'paragraph', text: lines.join(' ') }]
    const rest = lines.slice(1).join(' ').trim()
    return [{ type: 'heading', text: lines[0]!.slice(2).trim() }, ...(rest ? [{ type: 'paragraph' as const, text: rest }] : [])]
  })
}
