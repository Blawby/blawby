import type { ReleaseTrain } from '@stripe/stripe-js'

const stripeRelease: ReleaseTrain = 'dahlia'
export const stripeCheckoutLinks = [
  { rel: 'preconnect', href: 'https://js.stripe.com' } as const,
  { rel: 'preconnect', href: 'https://api.stripe.com', crossorigin: 'anonymous' } as const,
  { rel: 'preload', as: 'script', href: `https://js.stripe.com/${stripeRelease}/stripe.js` } as const,
]

/**
 * Starts the pay page and Stripe as soon as the guest's selection requires payment.
 * https://docs.stripe.com/js/including
 */
export function usePayPagePreload(paysNext: () => boolean) {
  const { organization } = useTenantOrganization()
  const router = useRouter()
  const account = computed(() => paysNext() ? organization.payments : null)
  useHead(() => ({ link: account.value ? stripeCheckoutLinks : [] }))
  watch(account, async (payments) => {
    if (!payments) return
    await Promise.all([
      preloadRouteComponents('/pay/checkout', router),
      import('~/utils/stripe-client').then(({ stripeClient }) => stripeClient(payments)),
    ])
  }, { immediate: true })
}
