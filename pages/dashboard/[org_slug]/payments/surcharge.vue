<template>
  <!-- Stripe's surcharge: the business names a rate, Stripe bounds it per card and never applies it to debit or prepaid. -->
  <DashboardLeafPanel id="organization-surcharge" :title="$t('cms.card_surcharge')" :lead="SURCHARGE_POLICY.surcharge" :footer="!connectPending && !connectError && account?.status === 'ready'" :saving="saving" :disabled="!dirty" :error="error" :save-label="account?.surcharge_basis_points === null ? $t('cms.turn_on_surcharge') : $t('cms.save_rate')" @save="save(parsed)">
    <UAlert v-if="connectError" color="error" :description="getErrorMessage(connectError, $t('cms.payment_settings_could_not_be_loaded'))" />
    <DashboardContentLoading v-else-if="connectPending" :label="$t('cms.loading_payment_settings')" />
    <template v-else-if="account?.status === 'ready'">
      <UFormField :label="$t('cms.surcharge_rate')" :description="$t('cms.percent_of_the_amount_up_to_stripe_s_cap_for_the_card')">
        <UInput v-model="percent" type="number" inputmode="decimal" :min="SURCHARGE_POLICY.minimum_basis_points / 100" :max="SURCHARGE_POLICY.maximum_basis_points / 100" step="0.01" :disabled="saving" class="w-32" :ui="{ trailing: 'pe-2' }" data-testid="card-surcharge">
          <template #trailing><span class="text-sm text-muted">%</span></template>
        </UInput>
      </UFormField>
      <template v-if="account.surcharge_basis_points !== null">
        <p class="mt-6 text-sm text-muted">{{ $t('cms.surcharging_is_on_at_value_1', { value_1: account.surcharge_basis_points / 100 }) }}</p>
        <UButton class="mt-3" :label="$t('cms.turn_off')" color="neutral" variant="outline" :loading="saving" @click="save(null)" />
      </template>
    </template>
    <p v-else class="text-base text-muted">{{ $t('cms.surcharging_starts_once_stripe_has_enabled_card_payments_for_this_business') }}</p>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { SURCHARGE_POLICY } from '~/shared/billing-model'
import { isConnectedAccount, useConnectAccount, type ConnectedAccount } from '~/composables/usePaymentsSettings'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.card_surcharge_blawby'), robots: 'noindex, nofollow' })

const dashboardApi = useDashboardApi()
const { account, setAccount, connectPending, connectError } = useConnectAccount()
/** The rate as a percent in the field; basis points are what the account stores. */
const percent = ref('')
watch(account, (value) => { percent.value = value?.surcharge_basis_points === null || value === null ? '' : String(value.surcharge_basis_points / 100) }, { immediate: true })
const parsed = computed(() => {
  const points = Math.round(Number(percent.value) * 100)
  return Number.isSafeInteger(points) && points >= SURCHARGE_POLICY.minimum_basis_points && points <= SURCHARGE_POLICY.maximum_basis_points ? points : null
})
const dirty = computed(() => !connectPending.value && !connectError.value && account.value?.status === 'ready' && parsed.value !== null && parsed.value !== account.value?.surcharge_basis_points)
const saving = ref(false)
const error = ref('')
async function save(points: number | null) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (connectPending.value || connectError.value || account.value?.status !== 'ready') throw new Error(t('cms.load_enabled_card_payment_settings_before_changing_the_surcharge'))
    const response = await dashboardApi<{ success: true; account: ConnectedAccount }>('/api/dashboard/connect/surcharge', {
      method: 'POST', body: { basis_points: points },
      validate: (value): value is { success: true; account: ConnectedAccount } => isRecord(value) && value.success === true && isConnectedAccount(value.account),
    })
    setAccount(response.account)
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_surcharge_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}
</script>
