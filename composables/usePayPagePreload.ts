/**
 * Loads the pay page's code and Stripe's form while the guest fills in the step before paying, once that step is
 * known to lead to a payment. Stripe asks for Stripe.js ahead of the checkout page: https://docs.stripe.com/js/including
 */
export function usePayPagePreload(paysNext: () => boolean) {
  const { organization } = useTenantOrganization()
  const router = useRouter()
  watch(paysNext, async () => {
    const { payments } = organization
    if (!payments) return
    await Promise.all([
      preloadRouteComponents('/pay/checkout', router),
      import('~/utils/stripe-client').then(({ stripeClient }) => stripeClient(payments)),
    ])
  }, { once: true })
}
