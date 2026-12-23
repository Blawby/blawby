import { defineHandler, HTTPError } from 'nitro'
import { sendRedirect } from 'nitro/h3'
import { getDashboardContext, requestedFrom } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { assertRoleAllows } from '~/server/utils/member-access'
import {
  buildStripeConnectOnboardingUrls,
  connectSetupRefusal,
  createStripeConnectOnboardingLink,
  paymentsStripe,
  readStripeCheckoutSetup,
} from '~/server/utils/stripe-connect'

export default defineHandler(async (event) => {
  const { env, db, organization } = await getDashboardContext(event, {})
  // Connecting the organization's Stripe account is an integration change:
  // owner and admin, per utils/organization-access.ts.
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })
  if (!env.NUXT_PUBLIC_PLATFORM_DOMAIN) {
    throw new HTTPError({ statusCode: 503, statusMessage: 'Stripe Connect is not configured', data: { code: 'CONNECT_NOT_CONFIGURED' } })
  }
  const setup = await readStripeCheckoutSetup(db, organization.id, env)
  const account = setup.connected
  if (!account?.stripe_account_id) throw new HTTPError({ statusCode: 409, statusMessage: 'Stripe onboarding has not started', data: { code: 'CONNECT_NOT_STARTED' } })
  const from = requestedFrom(organization.slug, event.url.searchParams.get('from') ?? undefined)
  // Stripe sends the owner here in the browser: a plan without payments leads to the introduction, which says so and has the upgrade.
  const refusal = connectSetupRefusal(organization, setup, applicationLocale(event))
  if (refusal?.upgrade) return sendRedirect(event, `${refusal.upgrade}?${new URLSearchParams({ from: from ?? 'payments' })}`, 303)
  if (refusal) throw refusal.error
  const onboardingUrl = await createStripeConnectOnboardingLink(
    paymentsStripe(env, account.livemode),
    { stripeAccountId: account.stripe_account_id, ...buildStripeConnectOnboardingUrls(env.NUXT_PUBLIC_PLATFORM_DOMAIN, organization.slug, account.livemode, from) },
  )
  return sendRedirect(event, onboardingUrl, 303)
})
