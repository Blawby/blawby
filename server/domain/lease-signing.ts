import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery } from '~/server/db'
import type { AgreementBooking } from './agreements'
import { conversationInviteToken } from './conversation-participants'
import { createDeliveryReceipt, deliverReceiptEmail, getDeliveryById, isDeliverySent, rewrittenEmailAttempt } from './guest-threads/deliveries'
import { guestThreadStatusMessage } from '~/server/notifications/guest-events'
import { organizationLogo } from '~/server/notifications/hero'
import { platformText } from '~/shared/platform-locales'
import { bookingEditorPath } from '~/shared/messages-contract'
import { getPlatformDomain, platformOrigin } from '~/server/utils/dashboard-notification-links'
import { getEmailDeliveryMode, type EmailInput } from '~/server/utils/email-delivery'
import { buildReplyToAddress } from '~/server/utils/reply-address'
import type { CloudflareEnv } from '~/server/utils/auth'

type Signer = { key: string; name: string; role: 'guest' | 'host'; email?: string; invite_id?: string }
type LeaseMail = {
  messageId: string; to: string; logo: string | null; heading: string; subject?: string; body: string; locale: string
  url?: string; label?: string; attachments?: EmailInput['attachments']; signer: Pick<Signer, 'key' | 'role'>
  delivery: { id: string; channel: 'email'; provider: 'resend' | 'log_only'; purpose: 'status_update' | 'owner_alert' }
}

async function agreementMailInput(env: CloudflareEnv, booking: AgreementBooking, mail: LeaseMail): Promise<EmailInput> {
  const { messageId, heading, body, locale, to } = mail
  const email = await (await import('~/server/emails/render')).renderNotificationEmail(guestThreadStatusMessage({
    locale, organizationName: booking.organizationName, organizationLogoUrl: mail.logo, heading, subject: mail.subject ?? heading,
    body, actionUrl: mail.url, actionLabel: mail.label,
  }), { platformDomain: getPlatformDomain(env) })
  // A reply to the conversation's address is recorded as the booker's or a member's, so nobody else is given one.
  const replyAs = mail.signer.role === 'host' && mail.signer.key.startsWith('user:') ? { kind: 'member' as const, userId: mail.signer.key.slice(5) }
    : mail.signer.key === `user:${booking.bookingUserId}` ? { kind: 'guest' as const } : null
  const replyTo = replyAs && await buildReplyToAddress(env, messageId, replyAs)
  return { ...email, to, fromName: booking.organizationName, emailPurpose: 'transactional', replyTo, attachments: mail.attachments }
}

/** The page an emailed invitation opens. Its token stays in the fragment, which no server or referrer receives. */
export function invitationUrl(env: CloudflareEnv, token: string, lease: boolean): string {
  const link = new URL('/messages/invite', platformOrigin(env))
  link.searchParams.set(lease ? 'lease' : 'invite', '1')
  link.hash = token
  return link.href
}

/** An invitation's link is stored only as a hash and lasts seven days, so each later email to its signer carries a new one. */
export async function renewedInvitation(conversationId: string, inviteId: string) {
  const { token, tokenHash, expiresAt } = await conversationInviteToken()
  return { token, writes: (attempt: string): BatchQuery[] => [{
    query: `UPDATE conversation_guest_invites SET token_hash = ?, expires_at = ? WHERE id = ? AND conversation_id = ?
      AND EXISTS (SELECT 1 FROM guest_thread_deliveries WHERE id = ?)`,
    params: [tokenHash, expiresAt, inviteId, conversationId, attempt],
  }] }
}

/** Lease mail stays with the conversation event that caused it. Sent again, it is a new attempt. `writes` stores what the links of this email need. */
export async function agreementEmail(env: CloudflareEnv, booking: AgreementBooking, mail: LeaseMail, { resend = false, writes }: { resend?: boolean; writes?: (attempt: string) => BatchQuery[] } = {}) {
  const { delivery: prepared, messageId, heading } = mail
  const recorded = await getDeliveryById(env.DB, prepared.id)
  const receipt = recorded ?? await createDeliveryReceipt(env.DB, {
    subject: { messageId }, channel: prepared.channel, provider: prepared.provider, purpose: prepared.purpose, idempotencyKey: prepared.id,
  })
  // Written before the new attempt: an attempt whose email could not be written would stay pending and refuse every later resend.
  const email = await agreementMailInput(env, booking, mail)
  const delivery = recorded && resend ? await rewrittenEmailAttempt(env.DB, recorded, writes) : receipt
  if (isDeliverySent(delivery)) return
  if (!recorded && writes) await executeBatch(env.DB, writes(delivery.id), { operation: 'Renew lease invitation' })
  const result = await deliverReceiptEmail(env.DB, { delivery, env, threadId: booking.conversationId, email })
  if (!isDeliverySent(result)) throw new HTTPError({
    statusCode: 502, message: result.error ?? heading, data: { code: 'DELIVERY_INCOMPLETE', field: 'delivery', delivery_id: result.id },
  })
}

export async function notifyLeaseSigned(env: CloudflareEnv, booking: AgreementBooking, input: {
  message: { id: string }; signer: Signer; signers: Signer[]
  /** Everyone who signs at the same point as this signer has: the next signers can. */
  turnPassed: boolean
  copy?: { filename: string; path: string }
  request: { email_signed_copy: boolean; locale: string }
}, resend = false) {
  const locale = input.request.locale
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const logo = await organizationLogo(env.DB, booking.organizationId)
  const leaseUrl = new URL(`${bookingEditorPath(booking.organizationSlug, booking.bookingId)}/agreement`, platformOrigin(env)).href
  const send = (signer: Signer, kind: string, heading: string, body: string, link?: string, attachments?: EmailInput['attachments'], writes?: (attempt: string) => BatchQuery[]) => {
    if (!signer.email) throw new Error('A lease signer has no delivery address')
    return agreementEmail(env, booking, { messageId: input.message.id, locale, to: signer.email, logo, heading, body, signer,
      url: link, label: link ? t('view_lease') : undefined, attachments,
      delivery: { id: `lease-${kind}:${input.message.id}:${signer.invite_id ?? signer.key}`, channel: 'email', purpose: signer.role === 'host' && !signer.invite_id ? 'owner_alert' : 'status_update',
        provider: getEmailDeliveryMode(env) === 'provider' ? 'resend' : 'log_only' },
    }, { resend, writes })
  }
  const host = input.signers.find(signer => signer.role === 'host' && !signer.invite_id)
  if (!host) throw new Error('A lease has no signing host')
  if (input.copy) {
    const attachments = [input.copy]
    await Promise.all(input.signers.filter(signer => signer.key !== host.key || input.request.email_signed_copy)
      .map(signer => send(signer, 'finalized', t('lease_finalized'), t('lease_finalized_email'), signer.key === host.key ? leaseUrl : undefined, attachments)))
    return
  }
  if (input.signer.role === 'host') {
    if (input.turnPassed) await send(host, 'your-turn', t('lease_signer_signed', { name: input.signer.name }), t('lease_your_turn'), leaseUrl)
    return
  }
  await send(host, 'tenant-signed', t('lease_signer_signed', { name: input.signer.name }), t('lease_signature_progress_email'), leaseUrl)
  if (!input.turnPassed) return
  const coOwners = input.signers.filter(signer => signer.role === 'host' && signer.invite_id)
  await Promise.all([
    send(host, 'tenants-signed', t('lease_all_tenants_signed'), t(coOwners.length ? 'lease_coowners_sign_next' : 'lease_your_turn'), leaseUrl),
    ...coOwners.map(async signer => {
      const { token, writes } = await renewedInvitation(booking.conversationId, signer.invite_id!)
      await send(signer, 'your-turn', t('lease_all_tenants_signed'), t('lease_your_turn'), invitationUrl(env, token, true), undefined, writes)
    }),
  ])
}
