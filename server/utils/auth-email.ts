import type { RenderedNotificationEmail } from '~/server/emails/render'
import { sendEmail, hashEmail, isLogOnlyEmailProviderId } from '~/server/utils/email-delivery'
import { resetPasswordMessage, signInCodeMessage, verifyEmailMessage } from '~/server/notifications/guest-events'

// Modules only some paths use, loaded by the path that needs one.
const loadEmailRender = () => import('~/server/emails/render')

export interface AuthEmailEnv {
  RESEND_API_KEY?: string
  EMAIL_FROM?: string
  EMAIL_DELIVERY_MODE?: string
  NUXT_PUBLIC_PLATFORM_DOMAIN?: string
}

function platformDomain(env: AuthEmailEnv): string {
  const configured = env.NUXT_PUBLIC_PLATFORM_DOMAIN?.trim()
  if (!configured) throw new Error('NUXT_PUBLIC_PLATFORM_DOMAIN is required')
  return configured
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
}

async function sendAuthEmail(
  env: AuthEmailEnv,
  opts: RenderedNotificationEmail & { to: string },
) {
  const result = await sendEmail(env, opts)
  if (result.status !== 'sent') {
    // Provider refusals can include the full recipient address.
    throw new Error(`Auth email ${result.status}: ${result.code}`)
  }
  console.info(isLogOnlyEmailProviderId(result.messageId) ?'auth_email_log_only' : 'auth_email_provider_accepted', {
    recipientHash: hashEmail(opts.to),
    subject: opts.subject,
    providerMessageId: result.messageId,
  })
}

export async function sendPasswordResetEmail(
  env: AuthEmailEnv,
  opts: { email: string, resetUrl: string },
) {
  const currentPlatformDomain = platformDomain(env)
  const email = await (await loadEmailRender()).renderNotificationEmail(resetPasswordMessage({ resetUrl: opts.resetUrl }), { platformDomain: currentPlatformDomain })

  await sendAuthEmail(env, { to: opts.email, ...email })
}

export async function sendVerificationEmail(
  env: AuthEmailEnv,
  opts: { email: string, verificationUrl: string },
) {
  const currentPlatformDomain = platformDomain(env)
  const email = await (await loadEmailRender()).renderNotificationEmail(verifyEmailMessage({ verificationUrl: opts.verificationUrl }), { platformDomain: currentPlatformDomain })

  await sendAuthEmail(env, { to: opts.email, ...email })
}

export async function sendSignInCode(env: AuthEmailEnv, opts: { email: string; otp: string; locale: string }) {
  const email = await (await loadEmailRender()).renderNotificationEmail(signInCodeMessage(opts), { platformDomain: platformDomain(env) })
  await sendAuthEmail(env, { to: opts.email, ...email })
}
