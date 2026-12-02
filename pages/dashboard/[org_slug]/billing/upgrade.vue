<template>
  <DashboardLeafPanel
    id="organization-upgrade"
    :back-to="servicePath"
    :title="title"
    :footer="dashboard.canUpdateBilling.value"
    :saving="busy"
    :error="error || (billingError ? getErrorMessage(billingError, $t('cms.the_plan_could_not_be_loaded')) : '')"
    :disabled="!billing || (onStarter && !chosen)"
    :save-label="onStarter ? $t('cms.continue_to_stripe') : $t('cms.agree_and_upgrade_to_business')"
    @save="upgrade"
  >
    <p v-if="!dashboard.canUpdateBilling.value" class="mb-6 text-base text-muted">{{ $t('cms.owners_change_the_plan') }}</p>
    <template v-if="onStarter && service !== 'managed-ads'">
      <URadioGroup
        v-model="chosen"
        :aria-label="$t('cms.plans')"
        :items="choices"
        variant="card"
        indicator="start"
        color="neutral"
        :ui="{
          fieldset: 'gap-4',
          item: 'min-w-0 items-start rounded-3xl bg-elevated p-5 sm:p-6',
          wrapper: 'min-w-0 flex-1',
          label: 'w-full',
        }"
        :disabled="!dashboard.canUpdateBilling.value"
      >
        <template #label="{ item }">
          <span class="flex items-baseline justify-between gap-2">
            <span class="text-lg font-semibold tracking-tight text-highlighted sm:text-xl">{{ item.label }}</span>
            <span class="shrink-0 text-base font-semibold text-highlighted">{{ item.price }}</span>
          </span>
          <span class="mt-3 flex min-h-20 items-center justify-between gap-2">
            <span class="flex min-w-0 flex-col gap-1.5 text-sm font-normal text-toned">
              <span v-for="feature in item.features" :key="feature" class="flex items-start gap-2">
                <UIcon name="i-lucide-check" class="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
                <span>{{ feature }}</span>
              </span>
            </span>
            <img :src="item.illustration" alt="" class="size-12 shrink-0 object-contain sm:size-24" />
          </span>
        </template>
      </URadioGroup>
      <p class="mt-5 text-sm text-muted">{{ $t('cms.stripe_shows_the_total_before_you_pay') }}</p>
    </template>
    <template v-else-if="billing">
      <DashboardSurface :presentation="dashboardPresentation" class="mb-4">
        <div class="flex items-center justify-between gap-4">
          <h2 class="text-2xl font-semibold text-highlighted">{{ planName(BUSINESS_PLAN_ID) }}</h2>
          <span class="shrink-0 text-base font-semibold text-highlighted">{{ formatRecurring(PAID_PLAN_PRICES[BUSINESS_PLAN_ID].monthly, 'USD') }}</span>
        </div>
      </DashboardSurface>
      <EditorNavigationList :groups="[{ id: 'changes', items: changes }]" />
      <p class="mt-5 border-t border-default pt-4 text-sm text-muted">{{ onStarter ? $t('cms.stripe_shows_the_total_before_you_pay') : $t('cms.this_upgrade_applies_immediately_stripe_calculates_any_prorated_charge_for_the_rest') }}</p>
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import EditorNavigationList, { type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import { BUSINESS_PLAN_ID, GROWTH_PLAN_ID, BUSINESS_ADDITIONS, PAID_PLAN_PRICES, STARTER_PLAN_ID, type NewSalePlanId } from '~/shared/billing-model'
import { offers, offer } from '~/shared/offers'
import { useOrganizationBilling } from '~/composables/usePaymentsSettings'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const dashboard = useDashboardOrganization()
const { startOrganizationCheckout } = useOrganizationSubscription()
const { plans, formatRecurring } = await usePlans()
const { billing, billingError } = await useOrganizationBilling()
const route = useRoute()
const service = computed(() => route.query.service === 'managed-ads' || route.query.service === 'strategy' ? route.query.service : undefined)
const servicePath = computed(() => service.value ? `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/billing/${service.value}` : undefined)
const onStarter = computed(() => billing.value?.plan === STARTER_PLAN_ID && !billing.value.stripeSubscriptionId)
const title = computed(() => onStarter.value && service.value !== 'managed-ads' ? t('cms.choose_a_plan') : t('cms.upgrade_to_business'))
useSeoMeta({ title: () => `${title.value} | Blawby`, robots: 'noindex, nofollow' })

// Business has nothing above it, and a plan already changing has no second change to start.
watchEffect(() => {
  const status = billing.value
  if (status && (!status.actions.changes.some(change => change.timing === 'immediate'))) showError({ statusCode: 404, get statusMessage() { return t('cms.there_is_no_upgrade_for_this_plan') } })
})

// Each addition leads with its offer's illustration, the same picture Menu and Today offered it with.
const changes = computed<EditorNavigationItem[]>(() => (BUSINESS_ADDITIONS.map(row => {
  const illustration = offers(registryLocale.value).find(item => item.id === row.id.replace('-', '_'))?.illustration
  return { ...row, ...(illustration ? { lead: { image: illustration, imageFit: 'contain' as const } } : {}) }
})))

const planName = (id: string) => plans.value.find(plan => plan.id === id)?.name ?? id
const choices = computed(() => ([GROWTH_PLAN_ID, BUSINESS_PLAN_ID] as const).map(id => ({
  value: id,
  label: planName(id),
  price: formatRecurring(PAID_PLAN_PRICES[id].monthly, 'USD'),
  illustration: `/images/offers/${id}-plan.webp`,
  features: id === GROWTH_PLAN_ID
    ? [offer('custom_domain', registryLocale.value).name, 'Social publishing', 'WhatsApp booking alerts']
    : [`Everything in ${planName(GROWTH_PLAN_ID)}`, ...BUSINESS_ADDITIONS.map(feature => feature.id === 'payments' ? 'Payments and direct stays' : feature.label)],
})))
// The plan an offer named starts chosen; otherwise the one the catalog recommends, so Continue is live.
const offered = choices.value.find(choice => choice.value === route.query.plan)?.value
const chosen = ref<NewSalePlanId>(offered ?? choices.value.find(choice => plans.value.find(plan => plan.id === choice.value)?.highlighted)?.value ?? GROWTH_PLAN_ID)

const busy = ref(false)
const error = ref('')
async function upgrade() {
  if (busy.value) return
  const plan = onStarter.value && service.value !== 'managed-ads' ? chosen.value : BUSINESS_PLAN_ID
  if (!plan) return
  const organizationId = dashboard.organization.value?.id
  if (!organizationId) throw new Error(t('cms.organization_context_is_unavailable'))
  busy.value = true
  error.value = ''
  try {
    await startOrganizationCheckout(organizationId, plan, service.value)
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_plan_could_not_be_changed'))
  } finally {
    busy.value = false
  }
}
</script>
