import { HTTPError } from 'nitro'
import type { PDFPage } from 'pdf-lib'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { agreementTextLayout } from '~/server/domain/agreements'
import type { ConversationRow } from '~/server/domain/conversations'
import type { CloudflareEnv } from '~/server/utils/auth'
import { formatBookingPolicySummary, parseBookingPolicy } from '~/server/utils/booking-policy-summary'
import { readR2Object } from '~/server/utils/cloudflare-r2'
import { buildMediaPlacementReplacementQueries, hydrateMediaAssetRefs } from '~/server/utils/media-asset-manager'
import { uploadResolvedMediaToAssetStore } from '~/server/utils/media-upload'
import { agreementLabel, type AgreementField } from '~/shared/agreements'
import { AGREEMENT_TEMPLATE_FIELDS, MAX_AGREEMENT_TEMPLATE_LENGTH, agreementTemplateFieldLabel, agreementTemplateFields, fillAgreementTemplate, type AgreementTemplateField } from '~/shared/agreement-templates'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import type { ProductKind } from '~/shared/product-details'
import { STAY_BOOKED_POLICIES, bookedPolicyTerms, type StayBookedPolicy } from '~/shared/stay-cancellation'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { localDateAt } from '~/utils/timezone'
import { isMonthToMonth, rentSettings } from '~/server/domain/rent-settings'
import { contractualRentPeriods, enteredStayInstallments, rentProjectionEnd, type StayInstallment } from '~/shared/stay-installments'
import type { StayChannel } from '~/shared/bookings'

/**
 * A business's own agreement template (#2038): private text on the listing's
 * `agreement_template` slot, filled from one booking's records into a PDF that
 * the ordinary send path then sends to sign. Blawby supplies no wording.
 */

const TEMPLATE_PLACEMENT = (productId: string) => ({ owner_type: 'product', owner_id: productId, slot: 'agreement_template' })

function fail(statusCode: number, code: string, message: string, field: string, extra: Record<string, unknown> = {}): never {
  throw new HTTPError({ statusCode, message, data: { code, field, ...extra } })
}

const templateQuery = `SELECT ma.r2_key FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
  WHERE mp.organization_id = ? AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.slot = 'agreement_template' AND mp.status = 'active'`

async function templateText(env: CloudflareEnv, r2Key: string): Promise<string> {
  const bytes = await readR2Object(env, r2Key, 'private')
  if (!bytes) throw new Error('The agreement template file is missing from storage')
  return new TextDecoder().decode(bytes)
}

/** The listing's template text, or null when it has none. */
export async function readAgreementTemplate(env: CloudflareEnv, db: DbClient, organizationId: string, productId: string): Promise<string | null> {
  const plan = prepareAgreementTemplate(organizationId, productId)
  return plan.read(env, (await executeBatch(db, [plan.query]))[0]!)
}

export function prepareAgreementTemplate(organization: string | { sql: string }, productId: string) {
  /** The stored file's key, or null when the offering has no template: whether one exists, without reading the file. */
  const key = (result: D1Result): string | null => {
    if (result.results.length > 1) throw new Error('The offering has multiple agreement templates')
    const row = result.results[0] as { r2_key: string | null } | undefined
    if (!row) return null
    if (!row.r2_key) throw new Error('The agreement template has no stored file')
    return row.r2_key
  }
  return { query: { query: templateQuery.replace('mp.organization_id = ?', `mp.organization_id = ${typeof organization === 'string' ? '?' : organization.sql}`),
    params: [...typeof organization === 'string' ? [organization] : [], productId] },
    key,
    async read(env: CloudflareEnv, result: D1Result): Promise<string | null> {
      const stored = key(result)
      return stored === null ? null : templateText(env, stored)
    },
  }
}

/** Save the listing's template; the file and its placement commit together. Null removes it. */
export async function saveAgreementTemplate(env: CloudflareEnv, db: DbClient, input: { organizationId: string; userId: string; productId: string; kind: ProductKind; text: unknown }): Promise<void> {
  if (input.text === null) {
    await executeBatch(db, buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: TEMPLATE_PLACEMENT(input.productId), media: [] }), { operation: 'Remove agreement template' })
    return
  }
  if (typeof input.text !== 'string' || !input.text.trim()) fail(422, 'VALIDATION_ERROR', 'Write the template, or remove it', 'text')
  if (input.text.length > MAX_AGREEMENT_TEMPLATE_LENGTH) fail(422, 'VALIDATION_ERROR', `The template is longer than ${MAX_AGREEMENT_TEMPLATE_LENGTH.toLocaleString('en-US')} characters`, 'text')
  const { unknown } = agreementTemplateFields(input.text)
  if (unknown) fail(422, 'UNKNOWN_TEMPLATE_FIELD', `{{${unknown}}} is not a booking field. Use one of: ${AGREEMENT_TEMPLATE_FIELDS.join(', ')}`, 'text')
  const buffer = new TextEncoder().encode(input.text) as Uint8Array<ArrayBuffer>
  await uploadResolvedMediaToAssetStore({
    db, env, organizationId: input.organizationId, userId: input.userId, source: 'uploaded', kind: 'file', contentType: 'text/markdown',
    buffer, filename: `${agreementLabel(input.kind)}.md`, placement: TEMPLATE_PLACEMENT(input.productId),
    // A listing has one agreement: the template replaces an uploaded PDF in the same batch.
    queries: assetId => [
      ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: TEMPLATE_PLACEMENT(input.productId), media: [{ asset_id: assetId }] }),
      ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: { owner_type: 'product', owner_id: input.productId, slot: 'agreement' }, media: [] }),
    ],
  })
}

/** Place an uploaded PDF as the listing's agreement, or remove it; the template goes in the same batch (a listing has one agreement). */
export async function saveAgreementPdf(db: DbClient, input: { organizationId: string; productId: string; assetId: string | null; removeTemplate: boolean }): Promise<void> {
  const media = input.assetId ? await hydrateMediaAssetRefs(db, { organizationId: input.organizationId, refs: [{ asset_id: input.assetId }], allowedKinds: ['file'], fieldName: 'asset_id' }) : []
  await executeBatch(db, [
    ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: { owner_type: 'product', owner_id: input.productId, slot: 'agreement' }, media }),
    ...(input.removeTemplate || media.length ? buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: TEMPLATE_PLACEMENT(input.productId), media: [] }) : []),
  ], { operation: 'Save agreement PDF' })
}

type Facts = {
  kind: ProductKind; offering: string; business_name: string; starts_at: string; ends_at: string; timezone: string
  total_minor: number | null; monthly_rate_minor: number | null; currency: string | null; deposit_minor: number | null; policy_json: string
  address: string | null; client_name: string | null; client_email: string | null; template_key: string | null
  owner: 'app' | 'channel'; channel: StayChannel; installments_json: string | null; paid_online: number; rent_settings_json: string | null
}

/** Everything a template can name, read in one statement with the template's own file. */
const factsQuery = `SELECT p.kind, p.name AS offering, o.name AS business_name, b.starts_at, b.ends_at, b.timezone, b.total_minor, b.monthly_rate_minor, b.currency, b.deposit_minor, b.policy_json, b.owner, b.channel, b.rent_settings_json,
    (SELECT json_extract(price_snapshot_json, '$.installments') FROM payments WHERE organization_id = b.organization_id AND subject_type = 'booking' AND subject_id = b.id ORDER BY created_at, id LIMIT 1) AS installments_json,
    EXISTS (SELECT 1 FROM payments WHERE organization_id = b.organization_id AND subject_type = 'booking' AND subject_id = b.id) AS paid_online,
    l.address, json_extract(c.payload_json, '$.guest.name') AS client_name, COALESCE(json_extract(c.payload_json, '$.guest.email'), u.email) AS client_email,
    (${templateQuery.replace('mp.organization_id = ?', 'mp.organization_id = b.organization_id').replace('mp.owner_id = ?', 'mp.owner_id = b.product_id')}) AS template_key
  FROM conversations c JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
  JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
  JOIN organization o ON o.id = b.organization_id
  LEFT JOIN business_locations l ON l.id = b.location_id AND l.organization_id = b.organization_id
  LEFT JOIN user u ON u.id = b.user_id
 WHERE c.id = ? AND c.organization_id = ? AND c.kind = 'booking'`

function day(at: string, timezone: string): string {
  // A nights booking holds local days; a timed one holds instants read in its own clock.
  if (at.length === 10) return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${at}T00:00:00Z`))
  return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: timezone }).format(new Date(at))
}

function cancellationText(facts: Facts): string {
  const policy = parseBookingPolicy(facts.policy_json)
  if (facts.kind === 'stay') {
    if (!policy.cancellation || !(STAY_BOOKED_POLICIES as readonly string[]).includes(policy.cancellation)) throw new Error('A stay was booked without a cancellation policy')
    const terms = bookedPolicyTerms(policy.cancellation as StayBookedPolicy, 'host')
    return [`${terms.label}.`, terms.summary, terms.detail].filter(Boolean).join(' ')
  }
  const item = formatBookingPolicySummary(policy, 'en', facts.kind).items.find(entry => entry.id === 'cancellation')
  if (!item) throw new Error('A booking policy has no cancellation term')
  return item.text
}

/** A stay owed by the month: each payment's day and amount, as the stay's ledger has them. */
function paymentSchedule(facts: Facts, money: (minor: number | null) => string | undefined): string | undefined {
  if (facts.kind !== 'stay') return undefined
  const localDay = (at: string) => at.length === 10 ? at : localDateAt(new Date(at), facts.timezone)
  const settings = rentSettings(facts.rent_settings_json)
  const { rent_schedule: schedule, rent_due_day: dueDay } = settings
  if (isMonthToMonth(settings)) {
    if (!schedule || !dueDay || !facts.monthly_rate_minor) return undefined
    const [first] = contractualRentPeriods({ check_in_date: localDay(facts.starts_at), check_out_date: localDay(facts.ends_at), monthly_rate_minor: facts.monthly_rate_minor }, dueDay, schedule,
      rentProjectionEnd(schedule.first_due_on)) ?? []
    if (!first) throw new Error('The signed rent schedule does not match its reservation')
    return `${day(first.due_on, facts.timezone)}: ${money(first.amount_minor)}; then ${money(facts.monthly_rate_minor)} due on day ${dueDay} of each month, month-to-month`
  }
  if (schedule && !facts.installments_json && facts.monthly_rate_minor && dueDay) {
    const periods = contractualRentPeriods({ check_in_date: localDay(facts.starts_at), check_out_date: localDay(facts.ends_at), monthly_rate_minor: facts.monthly_rate_minor }, dueDay, schedule,
      schedule.first_period ? localDay(facts.ends_at) : rentProjectionEnd(schedule.first_due_on))
    if (!periods) throw new Error('The signed rent schedule does not match its reservation')
    return periods.map(period => `${day(period.due_on, facts.timezone)}: ${money(period.amount_minor)}`).join('; ')
  }
  const months = facts.installments_json ? JSON.parse(facts.installments_json) as StayInstallment[]
    : facts.total_minor === null ? null
    : enteredStayInstallments({ owner: facts.owner, channel: facts.channel, check_in_date: localDay(facts.starts_at), check_out_date: localDay(facts.ends_at), total_minor: facts.total_minor, monthly_rate_minor: facts.monthly_rate_minor }, facts.paid_online === 1)
  if (!months) return undefined
  return months.map(month => `${day(month.period_start, facts.timezone)}: ${money(month.amount_minor)}`).join('; ')
}

/** What each field reads from this booking; a field the booking cannot fill has no entry. */
function fieldValues(facts: Facts, hostName: string): Partial<Record<AgreementTemplateField, string>> {
  const money = (minor: number | null) => minor !== null && isCurrencyCode(facts.currency) ? formatMinorAmount(minor, facts.currency) : undefined
  const monthly = facts.kind === 'stay' && isMonthToMonth(rentSettings(facts.rent_settings_json))
  const address = formatPostalAddress(parsePostalAddress(facts.address ? JSON.parse(facts.address) : null))
  const values: Partial<Record<AgreementTemplateField, string | undefined>> = {
    business_name: facts.business_name, client_name: facts.client_name?.trim() || undefined, client_email: facts.client_email?.trim() || undefined,
    host_name: hostName.trim() || undefined, offering: facts.offering, address: address || undefined,
    start_date: day(facts.starts_at, facts.timezone), end_date: monthly ? 'month-to-month' : day(facts.ends_at, facts.timezone),
    price: monthly ? facts.monthly_rate_minor === null ? undefined : `${money(facts.monthly_rate_minor)} per month` : money(facts.total_minor), payment_schedule: paymentSchedule(facts, money), deposit: money(facts.deposit_minor), cancellation_policy: cancellationText(facts),
    today: new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: facts.timezone }).format(new Date()),
  }
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<Record<AgreementTemplateField, string>>
}

const PAGE = { width: 612, height: 792, margin: 72 }

/**
 * Fill the listing's template from this booking and lay it out as a PDF, with
 * each signer's signature and date lines after the text. A field the booking
 * cannot fill refuses the document and names it.
 */
export async function generateAgreementFromTemplate(env: CloudflareEnv, conversation: ConversationRow, actor: { name: string }, signers: { key: string; name: string; role: 'guest' | 'host' }[]) {
  const facts = await queryFirst<Facts>(env.DB, factsQuery, [conversation.id, conversation.organization_id])
  if (!facts) fail(404, 'BOOKING_NOT_FOUND', 'This conversation has no booking', 'conversation_id')
  if (!facts.template_key) fail(409, 'NO_AGREEMENT_TEMPLATE', 'This listing has no agreement template', 'template')
  if (!signers.length || !signers.some(signer => signer.role === 'guest')) fail(422, 'NO_GUEST_SIGNER', 'Add at least one guest to sign', 'signers')
  const text = await templateText(env, facts.template_key)
  const values = fieldValues(facts, actor.name)
  const missing = agreementTemplateFields(text).fields.filter(field => values[field] === undefined)
  if (missing.length) {
    fail(422, 'TEMPLATE_FIELD_MISSING', `This booking has no ${missing.map(field => agreementTemplateFieldLabel(facts.kind, field).toLowerCase()).join(', ')} to fill the template with`, 'template', { fields: missing })
  }
  const blocks = fillAgreementTemplate(text, values)

  const [{ PDFDocument, StandardFonts, rgb }, { default: fontkit }] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const INK = rgb(0.09, 0.09, 0.11)
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  const [regular, bold] = await Promise.all([pdf.embedFont(StandardFonts.Helvetica), pdf.embedFont(StandardFonts.HelveticaBold)])
  const layout = agreementTextLayout(env, pdf)
  const width = PAGE.width - 2 * PAGE.margin
  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height])
  let y = PAGE.height - PAGE.margin
  const room = (needed: number) => {
    if (y - needed >= PAGE.margin) return
    page = pdf.addPage([PAGE.width, PAGE.height])
    y = PAGE.height - PAGE.margin
  }
  for (const block of blocks) {
    const heading = block.type === 'heading'
    const size = heading ? 14 : 11
    const lines = await layout(block.text, heading ? bold : regular, size, width)
    y -= heading ? 10 : 0
    for (const runs of lines) {
      room(size + 6)
      let x = PAGE.margin
      for (const run of runs) {
        page.drawText(run.text, { x, y: y - size, size, font: run.font, color: INK })
        x += run.width
      }
      y -= size + 6
    }
    y -= heading ? 4 : 10
  }

  // The signature lines: every guest, then the business, each with its signature and date.
  const ordered = [...signers.filter(signer => signer.role === 'guest'), ...signers.filter(signer => signer.role === 'host')]
  const fields: AgreementField[] = []
  const box = { signature: { width: 260, height: 34 }, date: { width: 140, height: 34 } }
  for (const signer of ordered) {
    const labels = await layout(signer.name, regular, 10, width)
    room(labels.length * 14 + 60)
    for (const runs of labels) {
      let x = PAGE.margin
      for (const run of runs) {
        page.drawText(run.text, { x, y: y - 10, size: 10, font: run.font, color: INK })
        x += run.width
      }
      y -= 14
    }
    const top = y - 2
    const lineY = top - box.signature.height
    page.drawLine({ start: { x: PAGE.margin, y: lineY }, end: { x: PAGE.margin + box.signature.width, y: lineY }, thickness: 0.8, color: INK })
    page.drawLine({ start: { x: PAGE.margin + 300, y: lineY }, end: { x: PAGE.margin + 300 + box.date.width, y: lineY }, thickness: 0.8, color: INK })
    page.drawText('Signature', { x: PAGE.margin, y: lineY - 11, size: 8, font: regular, color: INK })
    page.drawText('Date', { x: PAGE.margin + 300, y: lineY - 11, size: 8, font: regular, color: INK })
    const pageNumber = pdf.getPageCount()
    const fraction = (x: number, w: number) => ({ x: x / PAGE.width, y: (PAGE.height - top) / PAGE.height, width: w / PAGE.width, height: box.signature.height / PAGE.height })
    fields.push({ signer_key: signer.key, kind: 'signature', page: pageNumber, ...fraction(PAGE.margin, box.signature.width) })
    fields.push({ signer_key: signer.key, kind: 'date', page: pageNumber, ...fraction(PAGE.margin + 300, box.date.width) })
    y = lineY - 28
  }
  return { bytes: await pdf.save(), file_name: `${agreementLabel(facts.kind)}.pdf`, fields }
}
