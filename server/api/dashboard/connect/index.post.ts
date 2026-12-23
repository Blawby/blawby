import { defineHandler, HTTPError } from 'nitro'
import { readBody } from 'nitro/h3'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { getDashboardContext, requestedFrom } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { jsonResponse } from '~/server/utils/api-response'
import { buildAppPayoutsOnboardingUrls, buildStripeConnectOnboardingUrls, organizationPaymentsLivemode, readStripeCheckoutSetup, startStripeConnectOnboarding } from '~/server/utils/stripe-connect'

import { dashboardAuthorizationUrl } from '~/server/utils/auth'
import { executeBatch } from '~/server/db'
import { checkoutSellerFromRows, checkoutSellerQuery } from '~/server/utils/billing-access'
import { publishedPaymentTermsQuery } from '~/server/utils/content/pages'
import { isPaymentsFeeMode, PAYMENTS_FEE_TERMS_VERSION } from '~/shared/billing-model'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'

// Stripe-hosted onboarding: { country?, return_to?: "app", from? }. The dashboard returns to Payments, keeping `from`; the iPhone app
// (return_to "app") to /app/return/payouts, which hands back to krabiclaw://payouts/<outcome>.
export default defineHandler(async (event) => {
  requireFinancialBrowserOrAppRequest(event)
  const { env, db, session, organization } = await getDashboardContext(event, {})
  // Connecting the merchant account requires an explicit financial integration grant.
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })
  if (!env.NUXT_PUBLIC_PLATFORM_DOMAIN) {
    throw new HTTPError({ statusCode: 503, statusMessage: 'Stripe Connect is not configured', data: { code: 'CONNECT_NOT_CONFIGURED' } })
  }

  const userEmail = session.user.email
  if (typeof userEmail !== 'string' || !userEmail) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'Your account needs an email address before Stripe onboarding', data: { code: 'ACCOUNT_EMAIL_REQUIRED' } })
  }

  const body = await readBody(event) as { country?: unknown; return_to?: unknown; fee_mode?: unknown; accept_fee_terms?: unknown; fee_terms_version?: unknown; from?: unknown } | undefined
  if (body?.return_to !== undefined && body.return_to !== 'app') {
    throw new HTTPError({ statusCode: 422, statusMessage: 'return_to must be "app" when given', data: { code: 'VALIDATION_ERROR', field: 'return_to' } })
  }
  const from = requestedFrom(organization.slug, body?.from)
  if (body?.fee_mode !== undefined && !isPaymentsFeeMode(body.fee_mode)) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a payment fee method.', data: { code: 'VALIDATION_ERROR', field: 'fee_mode' } })
  }
  const [seller, terms] = await executeBatch(db, [checkoutSellerQuery({ query: '?', params: [organization.id] }), publishedPaymentTermsQuery])
  const setup = await readStripeCheckoutSetup(db, organization.id, env, checkoutSellerFromRows(seller!.results))
  const existing = setup.connected
  // Released iPhone builds (contract/1.9.6-74) ask for no fee method or terms: they open the payout page that does, signed in, which continues to Stripe, or to the plan that includes payments, and ends back at the app.
  if (!existing && body?.return_to === 'app' && body.fee_mode === undefined && body.accept_fee_terms === undefined) {
    const page = `/dashboard/${encodeURIComponent(organization.slug)}/payments/payout-method?${new URLSearchParams({ return_to: 'app', ...(typeof body.country === 'string' ? { country: body.country } : {}) })}`
    return jsonResponse({ success: true, account: null, onboarding_url: await dashboardAuthorizationUrl(env, event.req.headers, page) })
  }
  // Checkout's own check: a business whose plan has no payments cannot take one, so Stripe is not set up for it.
  if (setup.missing.includes('payments.entitlement')) {
    throw new HTTPError({ statusCode: 403, message: platformText(applicationLocale(event), 'cms.upgrade_to_business'), data: { code: 'financial_action_required', dashboard_url: `/dashboard/${encodeURIComponent(organization.slug)}/billing/payments`, missing: setup.missing } })
  }
  if (!existing && !body?.fee_mode) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a payment fee method.', data: { code: 'VALIDATION_ERROR', field: 'fee_mode' } })
  }
  if (!existing && (body?.accept_fee_terms !== true || body?.fee_terms_version !== PAYMENTS_FEE_TERMS_VERSION)) {
    throw new HTTPError({ statusCode: 422, message: 'Accept the Blawby Payments terms to continue.', data: { code: 'VALIDATION_ERROR', field: 'accept_fee_terms' } })
  }
  if (!existing && terms!.results.length !== 1) {
    throw new HTTPError({ statusCode: 409, message: 'Payments setup is unavailable until the updated terms are published.', data: { code: 'PAYMENT_TERMS_UNPUBLISHED' } })
  }
  const { account, url } = await startStripeConnectOnboarding(db, env, {
    organization,
    feeMode: body?.fee_mode ?? existing?.fee_mode ?? 'standard',
    acceptedBy: existing ? undefined : session.user.id,
    contactEmail: userEmail,
    country: typeof body?.country === 'string' ? body.country : null,
    urls: body?.return_to === 'app'
      ? buildAppPayoutsOnboardingUrls(env.NUXT_PUBLIC_PLATFORM_DOMAIN)
      : buildStripeConnectOnboardingUrls(env.NUXT_PUBLIC_PLATFORM_DOMAIN, organization.slug, organizationPaymentsLivemode(env, organization), from),
  })
  return jsonResponse({ success: true, account, onboarding_url: url })
})
