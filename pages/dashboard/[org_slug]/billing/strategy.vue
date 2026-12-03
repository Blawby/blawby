<template>
  <DashboardLeafPanel
    id="organization-strategy"
    :title="servicesRegistry(registryLocale).strategy.name"
    :footer="!!screen && (screen.can_end || screen.can_agree || next?.id === 'payment_method')"
    :saving="busy"
    :error="error || (servicesError ? getErrorMessage(servicesError, $t('cms.the_service_could_not_be_loaded')) : '')"
    :disabled="!services"
    :save-label="on ? $t('cms.turn_off') : next?.id === 'payment_method' ? next.label : $t('cms.agree_and_turn_on')"
    @save="next?.id === 'payment_method' && !on ? addPaymentMethod() : toggle()"
  >
    <div v-if="services && screen" class="mx-auto max-w-2xl space-y-6 pb-6">
      <UAlert v-if="success" color="success" variant="soft" icon="i-lucide-circle-check" :description="success" />
      <BillingServiceIntro :offer="serviceOffer" :price="priceLine" />
      <p v-if="canUpdate === false" class="text-sm text-muted">{{ $t('cms.owners_turn_services_on_and_off') }}</p>
      <ul v-if="screen" class="space-y-2 text-sm text-toned">
        <li v-for="requirement in screen.requirements" :key="requirement.id" class="flex items-center gap-2">
          <UIcon :name="requirement.met ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-4" />{{ requirement.label }}
        </li>
      </ul>
      <DashboardSurface v-if="on" :presentation="dashboardPresentation" class="space-y-3 text-sm text-toned">
        <p class="font-semibold text-highlighted">{{ $t('cms.on_since_value_1', { value_1: formatExactDateTime(services!.strategy!.since) }) }}</p>
        <p>{{ servicesRegistry(registryLocale).strategy.ending }}</p>
      </DashboardSurface>
      <template v-else-if="canUpdate">
        <DashboardSurface v-if="next" :presentation="dashboardPresentation" class="space-y-3">
          <p class="text-sm text-toned">{{ next.detail }}</p>
          <UButton v-if="next.to" :to="next.to" :label="next.label" trailing-icon="i-lucide-arrow-right" />
        </DashboardSurface>
        <p v-else-if="screen?.can_agree" class="text-sm text-toned">{{ servicesRegistry(registryLocale).strategy.consent }}</p>
      </template>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import BillingServiceIntro from '~/components/dashboard/BillingServiceIntro.vue'
import { offer } from '~/shared/offers'
import { services as servicesRegistry, SERVICE_PRICES, formatPlanPrice, formatPlanRecurring } from '~/shared/billing-model'
import { isServices, useOrganizationServices } from '~/composables/usePaymentsSettings'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.seo_and_marketing_strategy_blawby'), robots: 'noindex, nofollow' })

const serviceOffer = computed(() => (offer('strategy', registryLocale.value)))
const dashboardApi = useDashboardApi()
const { formatExactDateTime } = useHumanTime()
const { openBillingPortal } = useOrganizationSubscription()
const { servicesResource, services, servicesError, refreshServices } = await useOrganizationServices('strategy')
const screen = computed(() => servicesResource.value?.screen)
const next = computed(() => screen.value?.next_action)
const canUpdate = computed(() => servicesResource.value?.can_update)
const on = computed(() => !!services.value?.strategy)
const priceLine = computed(() => services.value?.strategy
  ? formatPlanRecurring(services.value.strategy.amount, services.value.strategy.currency)
  : `${formatPlanPrice(SERVICE_PRICES.strategy.monthly)} per month, added to your plan and billed with it.`)

const busy = ref(false)
const error = ref('')
const success = ref('')
// One attempt per consent: a retried submit deduplicates at Stripe, a later consent does not.
let attempt = crypto.randomUUID()
async function addPaymentMethod() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await openBillingPortal() }
  catch (cause) { error.value = getErrorMessage(cause, t('cms.stripe_s_billing_portal_could_not_be_opened')) }
  finally { busy.value = false }
}
async function toggle() {
  if (!services.value || busy.value) return
  busy.value = true
  error.value = ''
  success.value = ''
  try {
    const updated = await dashboardApi('/api/dashboard/services', { method: 'POST', body: { service: 'strategy', action: services.value.strategy ? 'end' : 'agree', attempt }, validate: isServices })
    servicesResource.value = updated
    attempt = crypto.randomUUID()
    await refreshServices()
    if (servicesError.value) throw new Error(t('cms.the_service_changed_but_its_current_requirements_could_not_be_read_value', { value_1: getErrorMessage(servicesError.value, t('cms.reopen_the_service_before_another_change')) }))
    success.value = updated.services.strategy ? 'The strategy service is on. Julia will be in touch to set up your weekly meeting and chat.' : 'The strategy service is off.'
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_strategy_service_could_not_be_changed'))
  } finally {
    busy.value = false
  }
}
</script>
