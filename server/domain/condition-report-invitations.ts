import { HTTPError } from 'nitro'
import { executeBatch, queryAll } from '~/server/db'
import { changeConditionReport, conditionPhotoLinks, conditionReportFromRows, conditionReportQueries, missingReport, readConditionReports, type ConditionRead } from '~/server/domain/condition-reports'
import { guestThreadStatusMessage } from '~/server/notifications/guest-events'
import { platformOrigin, getPlatformDomain } from '~/server/utils/dashboard-notification-links'
import { hmacHex, timingSafeEqual } from '~/server/utils/reply-address'
import { sendEmail } from '~/server/utils/email-delivery'
import { getPersistedSourceLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import type { CloudflareEnv } from '~/server/utils/auth'
import { CONDITION_KINDS, type ConditionKind } from '~/shared/condition-report'

function signLink(env: CloudflareEnv, identity: string, key: string) {
  if (!env.EMAIL_REPLY_SECRET) throw new Error('EMAIL_REPLY_SECRET is required for condition report links')
  return hmacHex(env.EMAIL_REPLY_SECRET, JSON.stringify(['condition-report', identity, key]), 32)
}

export async function conditionReportToken(env: CloudflareEnv, read: ConditionRead, kind: ConditionKind, key: string) {
  const expiry = Math.floor(Date.now() / 86_400_000) + 90
  const recipient = await signLink(env, JSON.stringify([read.booking.organization_id, read.booking.booking_id, kind]), key)
  const identity = [read.booking.organization_id, read.booking.booking_id, kind, String(expiry), recipient].map(value => encodeURIComponent(value).replaceAll('.', '%2E')).join('.')
  return `${identity}.${await signLink(env, identity, 'link')}`
}

/** Agreement finalization offers the lease's tenants a link before the host finishes the inspection. A renewal keeps the tenancy's first report. */
export async function inviteTenantsToConditionReport(env: CloudflareEnv, organizationId: string, bookingId: string, leaseDocumentId: string) {
  const rows = await executeBatch(env.DB, conditionReportQueries({ organization: { sql: '?', params: [organizationId] }, booking: { sql: '?', params: [bookingId] } }), { operation: 'Read lease tenants for move-in' })
  if (!rows[0]?.results.length) return
  const read = conditionReportFromRows(rows)
  const { planLeaseEndReminder } = await import('~/server/domain/rent-reminders')
  await planLeaseEndReminder(env.DB, env, organizationId, bookingId)
  if (read.tenants?.length && read.booking.first_term_id === bookingId) await sendConditionReportLinks(env, read, 'move_in', leaseDocumentId)
}

export async function sendConditionReportLinks(env: CloudflareEnv, read: ConditionRead, kind: ConditionKind, deliveryId: string) {
  const report = read.reports.find(report => report.kind === kind)
  const tenants = report?.tenant_keys ?? read.tenants
  if (!tenants?.length) throw missingReport()
  const rows = await queryAll<{ id: string; email: string }>(env.DB, 'SELECT id, email FROM user WHERE id IN (SELECT value FROM json_each(?))',
    [JSON.stringify(tenants.filter(tenant => tenant.key.startsWith('user:')).map(tenant => tenant.key.slice(5)))])
  const accounts = new Map(rows.map(row => [row.id, row.email]))
  const organization = (await queryAll<{ name: string }>(env.DB, 'SELECT name FROM organization WHERE id = ?', [read.booking.organization_id]))[0]
  if (!organization) throw new Error('The condition report has no organization')
  const { locale } = await getPersistedSourceLocale(env.DB, read.booking.organization_id)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const title = t(`condition_${kind}`)
  const { renderNotificationEmail } = await import('~/server/emails/render')
  await Promise.all(tenants.map(async ({ key }) => {
    const email = key.startsWith('email:') ? key.slice(6) : accounts.get(key.slice(5))
    if (!email) throw new HTTPError({ statusCode: 422, message: 'Add an email address for each selected tenant.' })
    const token = await conditionReportToken(env, read, kind, key)
    const link = new URL(`/condition-report/${encodeURIComponent(token)}`, platformOrigin(env)).href
    const message = guestThreadStatusMessage({ locale, organizationName: organization.name, organizationLogoUrl: null, heading: title, subject: title,
      body: t(report?.status === 'submitted' ? 'condition_email_ready' : 'condition_report_preparing'),
      actionUrl: link, actionLabel: t('condition_summary') })
    const result = await sendEmail(env, { ...await renderNotificationEmail(message, { platformDomain: getPlatformDomain(env) }), to: email,
      fromName: organization.name, emailPurpose: 'transactional', idempotencyKey: `condition-report:${deliveryId}:${key}` })
    if (result.status !== 'sent') throw new HTTPError({ statusCode: 502, message: 'The condition report email could not be sent.', data: { code: result.code } })
  }))
}

async function resolveTenant(env: CloudflareEnv, token: string) {
  const parts = token.split('.')
  const [organization, booking, kind, until, recipient, signature] = parts
  if (parts.length !== 6 || !organization || !booking || !kind || !until || !recipient || !signature || !/^[a-f0-9]{64}$/.test(signature)
    || !CONDITION_KINDS.includes(kind as ConditionKind) || !/^\d{5}$/.test(until) || Number(until) <= Math.floor(Date.now() / 86_400_000)) throw missingReport()
  if (![organization, booking].every(value => /^(?:[A-Za-z0-9_~!()*'-]|%(?:25|2E|3A|40|2F))+$/.test(value))) throw missingReport()
  const identity = parts.slice(0, 5).join('.')
  if (!timingSafeEqual(await signLink(env, identity, 'link'), signature)) throw missingReport()
  const read = await readConditionReports(env.DB, decodeURIComponent(organization), decodeURIComponent(booking))
  const report = read.reports.find(report => report.kind === kind)
  const recipients = report?.tenant_keys ?? read.tenants ?? []
  const matches = await Promise.all(recipients.map(async tenant => timingSafeEqual(await signLink(env, JSON.stringify([read.booking.organization_id, read.booking.booking_id, kind]), tenant.key), recipient)))
  const tenant = recipients[matches.indexOf(true)]
  if (!tenant) throw missingReport()
  return { read, kind: kind as ConditionKind, report, tenant }
}

export async function readTenantConditionReport(env: CloudflareEnv, token: string) {
  const { read, kind, report, tenant } = await resolveTenant(env, token)
  const submitted = report?.status === 'submitted' ? report : null
  const links = submitted ? await conditionPhotoLinks(env, read.photos.filter(photo => photo.slot.startsWith(`condition_report.${submitted.id}.`))) : {}
  return { kind, currency: read.booking.currency, acknowledged_at: submitted?.acknowledgements[tenant.key] ?? null,
    report: submitted ? { rooms: submitted.rooms, items: submitted.items.map(({ report_id: _report, photo_ids, ...item }) => ({ ...item, photos: photo_ids.map(id => links[id]!) })) } : null }
}

export async function acknowledgeConditionReport(env: CloudflareEnv, token: string) {
  const { report, tenant } = await resolveTenant(env, token)
  if (report?.status !== 'submitted') throw missingReport()
  const at = new Date().toISOString()
  await executeBatch(env.DB, [{ query: `UPDATE condition_reports SET acknowledgements = json_patch(acknowledgements, ?)
    WHERE id = ? AND status = 'submitted' AND NOT EXISTS (SELECT 1 FROM json_each(acknowledgements) WHERE key = ?)`,
  params: [JSON.stringify({ [tenant.key]: at }), report.id, tenant.key] }], { operation: 'Acknowledge condition report' })
  return readTenantConditionReport(env, token)
}

/** Dashboard and MCP submit the same report and notify the same selected tenants. */
export async function saveConditionReport(env: CloudflareEnv, organizationId: string, actorId: string, bookingId: string, kind: ConditionKind, input: unknown) {
  const read = await changeConditionReport(env, organizationId, actorId, bookingId, kind, input)
  const report = read.reports.find(report => report.kind === kind)!
  if (report.status === 'submitted') await sendConditionReportLinks(env, read, kind, report.id)
  return read
}
