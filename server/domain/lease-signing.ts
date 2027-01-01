import { HTTPError } from 'nitro'
import type { BatchQuery } from '~/server/db'
import type { AgreementBooking } from './agreements'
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
  url?: string; label?: string; attachments?: EmailInput['attachments']; memberUserId?: string
  delivery: { id: string; channel: 'email'; provider: 'resend' | 'log_only'; purpose: 'status_update' | 'owner_alert' }
}

async function agreementMailInput(env: CloudflareEnv, booking: AgreementBooking, mail: LeaseMail): Promise<EmailInput> {
  const { messageId, heading, body, locale, to } = mail
  const email = await (await import('~/server/emails/render')).renderNotificationEmail(guestThreadStatusMessage({
    locale, organizationName: booking.organizationName, organizationLogoUrl: mail.logo, heading, subject: mail.subject ?? heading,
    body, actionUrl: mail.url, actionLabel: mail.label,
  }), { platformDomain: getPlatformDomain(env) })
  const replyTo = await buildReplyToAddress(env, messageId, mail.memberUserId ? { kind: 'member', userId: mail.memberUserId } : { kind: 'guest' })
  return { ...email, to, fromName: booking.organizationName, emailPurpose: 'transactional', replyTo, attachments: mail.attachments }
}

/** Lease mail stays with the conversation event that caused it. Sent again, it is a new attempt, with what its new links need written beside it. */
export async function agreementEmail(env: CloudflareEnv, booking: AgreementBooking, mail: LeaseMail, resend?: (attempt: string) => BatchQuery[]) {
  const { delivery: prepared, messageId, heading } = mail
  const recorded = await getDeliveryById(env.DB, prepared.id)
  const delivery = recorded ? resend ? await rewrittenEmailAttempt(env.DB, recorded, resend) : recorded : await createDeliveryReceipt(env.DB, {
    subject: { messageId }, channel: prepared.channel, provider: prepared.provider, purpose: prepared.purpose, idempotencyKey: prepared.id,
  })
  if (isDeliverySent(delivery)) return
  const result = await deliverReceiptEmail(env.DB, { delivery, env, threadId: booking.conversationId, email: await agreementMailInput(env, booking, mail) })
  if (!isDeliverySent(result)) throw new HTTPError({
    statusCode: 502, message: result.error ?? heading, data: { code: 'DELIVERY_INCOMPLETE', field: 'delivery', delivery_id: result.id },
  })
}

export async function notifyLeaseSigned(env: CloudflareEnv, booking: AgreementBooking, input: {
  message: { id: string }; signer: Signer; signers: Signer[]; allGuestsSigned: boolean
  copy?: { filename: string; path: string }
  request: { email_signed_copy: boolean; locale: string }
}, resend = false) {
  if (!input.copy && input.signer.role !== 'guest') return
  const locale = input.request.locale
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const logo = await organizationLogo(env.DB, booking.organizationId)
  const leaseUrl = new URL(`${bookingEditorPath(booking.organizationSlug, booking.bookingId)}/agreement`, platformOrigin(env)).href
  const send = (signer: Signer, kind: string, heading: string, body: string, link?: string, attachments?: EmailInput['attachments']) => {
    if (!signer.email) throw new Error('A lease signer has no delivery address')
    const memberUserId = signer.role === 'host' && !signer.invite_id ? signer.key.slice(5) : undefined
    return agreementEmail(env, booking, { messageId: input.message.id, locale, to: signer.email, logo, heading, body, memberUserId,
      url: link, label: link ? t('view_lease') : undefined, attachments,
      delivery: { id: `lease-${kind}:${input.message.id}:${signer.invite_id ?? signer.key}`, channel: 'email', purpose: memberUserId ? 'owner_alert' : 'status_update',
        provider: getEmailDeliveryMode(env) === 'provider' ? 'resend' : 'log_only' },
    }, resend ? () => [] : undefined)
  }
  const host = input.signers.find(signer => signer.role === 'host' && !signer.invite_id)
  if (!host) throw new Error('A lease has no signing host')
  if (input.copy) {
    const attachments = [input.copy]
    await Promise.all(input.signers.filter(signer => signer.key !== host.key || input.request.email_signed_copy)
      .map(signer => send(signer, 'finalized', t('lease_finalized'), t('lease_finalized_email'), signer.key === host.key ? leaseUrl : undefined, attachments)))
    return
  }
  await send(host, 'tenant-signed', t('lease_signer_signed', { name: input.signer.name }), t('lease_signature_progress_email'), leaseUrl)
  if (input.allGuestsSigned) {
    const coOwners = input.signers.some(signer => signer.role === 'host' && signer.invite_id)
    await send(host, 'tenants-signed', t('lease_all_tenants_signed'), t(coOwners ? 'lease_coowners_sign_next' : 'lease_your_turn'), leaseUrl)
  }
}
