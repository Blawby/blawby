import { loadStripe, type Stripe } from '@stripe/stripe-js'

/** The business's Stripe account and the key its checkout opens with, both public. */
export interface PaymentAccount { stripe_account_id: string; publishable_key: string }

let current: { account: PaymentAccount; stripe: Promise<Stripe | null> } | null = null

/**
 * One Stripe object per account, as Stripe asks for: the one started while the guest was
 * booking is the one the pay page mounts its form with. A failed load is not kept, so trying
 * again loads Stripe.js again.
 */
export function stripeClient(account: PaymentAccount): Promise<Stripe | null> {
  if (current?.account.publishable_key === account.publishable_key && current.account.stripe_account_id === account.stripe_account_id) return current.stripe
  const stripe = loadStripe(account.publishable_key, { stripeAccount: account.stripe_account_id }).catch((cause: unknown) => {
    current = null
    throw cause
  })
  current = { account, stripe }
  return stripe
}
