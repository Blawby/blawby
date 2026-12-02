<template>
  <DashboardLeafPanel
    id="organization-managed-ads"
    :title="servicesRegistry(registryLocale).managed_ads.name"
    :footer="!!screen && (screen.can_end || screen.can_agree || next?.id === 'payment_method')"
    :saving="busy"
    :disabled="!services"
    :error="error || (servicesError ? getErrorMessage(servicesError, $t('cms.the_service_could_not_be_loaded')) : '')"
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
        <p class="font-semibold text-highlighted">{{ $t('cms.on_since_value_1', { value_1: formatExactDateTime(services!.managed_ads!.agreed_at) }) }}</p>
        <p>{{ servicesRegistry(registryLocale).managed_ads.ending }}</p>
      </DashboardSurface>
      <template v-else-if="canUpdate">
        <DashboardSurface v-if="next" :presentation="dashboardPresentation" class="space-y-3">
          <p class="text-sm text-toned">{{ next.detail }}</p>
          <UButton v-if="next.to" :to="next.to" :label="next.label" trailing-icon="i-lucide-arrow-right" />
        </DashboardSurface>
        <p v-else-if="met" class="text-sm text-toned">{{ servicesRegistry(registryLocale).managed_ads.consent }}</p>
      </template>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import BillingServiceIntro from '~/components/dashboard/BillingServiceIntro.vue'
import { offer } from '~/shared/offers'
import { services as servicesRegistry } from '~/shared/billing-model'
import { isServices, useOrganizationServices } from '~/composables/usePaymentsSettings'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.managed_ads_blawby'), robots: 'noindex, nofollow' })


const route = useRoute()
const serviceOffer = computed(() => (offer('managed_ads', registryLocale.value)))
const dashboardApi = useDashboardApi()
const { openBillingPortal } = useOrganizationSubscription()
const { formatExactDateTime } = useHumanTime()
const { servicesResource, services, refreshServices, servicesError } = await useOrganizationServices('managed_ads')
const screen = computed(() => servicesResource.value?.screen)
const canUpdate = computed(() => servicesResource.value?.can_update)
const on = computed(() => !!services.value?.managed_ads)
const met = computed(() => screen.value?.can_agree)
const priceLine = computed(() => (`${servicesRegistry(registryLocale.value).managed_ads.price[0]!.toUpperCase()}${servicesRegistry(registryLocale.value).managed_ads.price.slice(1)}, added to your plan's invoice.`))
const next = computed(() => screen.value?.next_action)
const busy = ref(false)
const error = ref('')
const success = ref('')
async function addPaymentMethod() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await openBillingPortal()
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.stripe_s_billing_portal_could_not_be_opened'))
  } finally {
    busy.value = false
  }
}
async function toggle() {
  if (!services.value || busy.value) return
  busy.value = true
  error.value = ''
  success.value = ''
  try {
    const updated = await dashboardApi('/api/dashboard/services', { method: 'POST', body: { service: 'managed_ads', action: services.value.managed_ads ? 'end' : 'agree' }, validate: isServices })
    servicesResource.value = updated
    clearNuxtData(`dashboard-integrations:${String(route.params.org_slug)}`)
    await refreshServices()
    if (servicesError.value) {
      // Nuxt records refresh errors instead of rejecting. Keep the actual write
      // result visible, and report the failed independent read before success.
      servicesResource.value = updated
      throw new Error(t('cms.managed_ads_was_turned_value_1_but_its_status_could_not_be', { value_1: updated.services.managed_ads ? t('cms.on_b8d31e') : t('cms.off'), value_2: getErrorMessage(servicesError.value, t('cms.reload_to_check_its_status')) }))
    }
    success.value = updated.services.managed_ads ? 'Managed ads is on. Chris will be in touch to set up your weekly meeting.' : 'Managed ads is off.'
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.managed_ads_could_not_be_changed'))
  } finally {
    busy.value = false
  }
}
</script>
