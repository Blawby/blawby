<template>
  <CatalogScreenPage id="organization-billing" index :name="t('cms.plan_and_billing')" :endpoint="billingScreenEndpoint(slug, 'index', returned)" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { billingScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => t('cms.plan_and_billing_blawby'), robots: 'noindex, nofollow' })
const route = useRoute()
const router = useRouter()
const slug = String(route.params.org_slug)
const { trackSubscriptionCheckoutSuccess } = useAnalytics()
const organization = useDashboardOrganization().organization
// Stripe sends the owner back with success or canceled, and the pricing page with the plan to buy: the document says what they mean, then the address is cleaned.
const { success, plan, canceled, checkout, ...rest } = route.query
const first = (value: unknown) => typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : undefined
const returned = { success: first(success), plan: first(plan), canceled: first(canceled), checkout: first(checkout) }
onMounted(async () => {
  if (returned.success === 'true' && organization.value?.id) trackSubscriptionCheckoutSuccess(organization.value.id, returned.plan)
  if (success || plan || canceled || checkout) await router.replace({ query: rest })
})
</script>
