<template>
  <!-- Airbnb's Payouts: How you get paid — the bank row with Edit, Add payout method, and a Need help card. Every control acts at once at Stripe, so there is nothing to Save. -->
  <DashboardLeafPanel id="organization-payout-method" :title="$t('cms.how_you_get_paid')" :lead="connectPending || connectError ? undefined : payout ? $t('cms.your_money_goes_to_the_bank_account_on_file_with_stripe') : $t('cms.add_a_payout_method_with_stripe_to_receive_your_earnings')" :footer="false">
    <UAlert v-if="failure" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :title="connectError ? $t('cms.payment_settings_could_not_be_loaded') : countriesError ? $t('cms.business_countries_could_not_be_loaded') : $t('cms.stripe_setup_could_not_continue')" :description="failure" />

    <DashboardContentLoading v-if="connectPending" :label="$t('cms.loading_payout_settings')" />

    <DashboardContentLoading v-if="needsCountry && !connectError && !connectPending && countriesPending" :label="$t('cms.loading_countries')" />
    <UFormField v-else-if="needsCountry && !connectError && !connectPending" :label="$t('cms.business_country')" :description="$t('cms.where_your_business_is_legally_established_only_countries_supported_for_stripe_online')">
      <CountrySelect v-model="country" :items="countries" class="w-full" :placeholder="$t('cms.choose_a_country')" />
    </UFormField>

    <UButton v-if="!account && !connectError && !connectPending" class="mt-6" size="xl" :loading="starting" :disabled="needsCountry && !country" :label="$t('cms.add_payout_method')" @click="startOnboarding" />

    <template v-else-if="account && !connectError && !connectPending">
      <div v-if="payout" class="flex items-center gap-4 py-4">
        <UIcon name="i-lucide-landmark" class="size-8 shrink-0 text-highlighted" />
        <div class="min-w-0 flex-1">
          <p class="flex items-center gap-2 text-base font-medium text-highlighted">{{ $t('cms.bank_account') }} <UBadge color="neutral" variant="subtle" size="sm" :label="$t('cms.default')" /></p>
          <p class="mt-0.5 text-sm text-muted">{{ payout.bank_name ?? $t('cms.bank_account') }}, ••••{{ payout.last4 }} ({{ payout.currency }})</p>
        </div>
        <UButton :label="$t('cms.edit')" color="neutral" variant="outline" :loading="openingDashboard" @click="openDashboard" />
      </div>
      <p v-if="payout" class="text-sm text-muted">{{ scheduleLabel }}.</p>

      <UAlert v-if="account.requirements.length" class="mt-6" color="warning" variant="soft" icon="i-lucide-list-checks" :title="$t('cms.stripe_needs_more_information')" :description="status.description" />
      <p v-else-if="account.status !== 'ready'" class="mt-6 text-base text-muted">{{ status.description }}</p>

      <UButton v-if="canContinueOnboarding" class="mt-6" size="xl" :loading="starting" :disabled="needsCountry && !country" :label="account.status === 'creation_failed' ? $t('cms.retry_stripe_setup') : $t('cms.continue_stripe_setup')" @click="startOnboarding" />
      <UButton v-else-if="!payout" class="mt-6" size="xl" :label="$t('cms.add_payout_method')" :loading="openingDashboard" @click="openDashboard" />
    </template>

    <PaymentsHelp class="mt-10" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">


import PaymentsHelp from '~/components/dashboard/PaymentsHelp.vue'
import { connectStatusPresentation, isConnectedAccount, useConnectAccount, type ConnectedAccount } from '~/composables/usePaymentsSettings'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.how_you_get_paid_blawby'), robots: 'noindex, nofollow' })

const dashboardApi = useDashboardApi()
const route = useRoute()
const router = useRouter()
const { connect, connectError, connectPending, refreshConnect, account, payout, setAccount } = useConnectAccount()
type CountryChoices = { success: true; countries: string[]; suggested_country: string | null }
const selectedCountry = ref<string>()
const needsCountry = computed(() => !account.value?.stripe_account_id)
// Read country choices only while a country is still to be chosen.
const { data: countryList, error: countriesError, status: countriesStatus, execute: loadCountries } = useAsyncData(`dashboard-connect-countries:${String(route.params.org_slug)}`,
  () => dashboardApi<CountryChoices>('/api/dashboard/connect/countries', {
    validate: (value): value is CountryChoices => isRecord(value) && value.success === true
      && Array.isArray(value.countries) && value.countries.every(code => typeof code === 'string')
      && (value.suggested_country === null || typeof value.suggested_country === 'string' && value.countries.includes(value.suggested_country)),
  }),
  { server: false, lazy: true, immediate: false })
const country = computed({
  get: () => selectedCountry.value ?? countryList.value?.suggested_country ?? undefined,
  set: value => { selectedCountry.value = value },
})
watch(() => route.params.org_slug, () => { selectedCountry.value = undefined })
watch(() => !connectPending.value && !connectError.value && needsCountry.value, (needed) => { if (needed && countriesStatus.value === 'idle') void loadCountries() }, { immediate: true })
const countriesPending = computed(() => countriesStatus.value === 'idle' || countriesStatus.value === 'pending')
const countries = computed(() => {
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  return (countryList.value?.countries ?? []).map(code => ({ code, name: names.of(code) ?? code })).sort((a, b) => a.name.localeCompare(b.name))
})
const scheduleLabel = computed(() => {
  const schedule = payout.value?.schedule
  if (!schedule) return ''
  return schedule.interval === 'daily' ? t('cms.available_funds_sent_daily') : schedule.interval === 'weekly' ? t('cms.available_funds_sent_weekly') : schedule.interval === 'monthly' ? t('cms.available_funds_sent_monthly') : t('cms.available_funds_sent_when_you_ask')
})
const starting = ref(false)
const openingDashboard = ref(false)
const errorMessage = ref<string | null>(null)
const failure = computed(() => (connectError.value ? getErrorMessage(connectError.value, t('cms.stripe_connect_status_could_not_be_loaded')) : countriesError.value ? getErrorMessage(countriesError.value, t('cms.stripe_s_countries_could_not_be_loaded')) : errorMessage.value))
const canContinueOnboarding = computed(() => account.value !== null && account.value.status !== 'ready')
const status = computed(() => connectStatusPresentation(account.value?.status, presentationLocale.value))
const isAccountReply = (value: unknown): value is { success: true; account: ConnectedAccount } => isRecord(value) && value.success === true && isConnectedAccount(value.account)

async function openDashboard() {
  openingDashboard.value = true
  try {
    if (connectPending.value || connectError.value || !connect.value) throw new Error(t('cms.load_payment_settings_before_opening_stripe'))
    const result = await dashboardApi<{ url: string }>('/api/dashboard/connect/dashboard', { method: 'POST', validate: (value): value is { url: string } => isRecord(value) && typeof value.url === 'string' })
    await navigateTo(result.url, { external: true })
  } catch (error) {
    errorMessage.value = getErrorMessage(error, t('cms.stripe_dashboard_could_not_be_opened'))
  } finally {
    openingDashboard.value = false
  }
}

async function startOnboarding() {
  starting.value = true
  errorMessage.value = null
  try {
    if (connectPending.value || connectError.value || !connect.value) throw new Error(t('cms.load_payment_settings_before_starting_stripe_setup'))
    const response = await dashboardApi<{ success: true; account: ConnectedAccount; onboarding_url: string }>('/api/dashboard/connect', {
      method: 'POST', body: { country: country.value },
      validate: (value): value is { success: true; account: ConnectedAccount; onboarding_url: string } => isAccountReply(value) && typeof (value as { onboarding_url?: unknown }).onboarding_url === 'string',
    })
    setAccount(response.account)
    await navigateTo(response.onboarding_url, { external: true })
  } catch (error) {
    errorMessage.value = getErrorMessage(error, t('cms.stripe_onboarding_could_not_be_started'))
  } finally {
    starting.value = false
  }
}

async function refreshStatus() {
  if (account.value === null || account.value.stripe_account_id === null) return
  errorMessage.value = null
  try {
    const response = await dashboardApi<{ success: true; account: ConnectedAccount }>('/api/dashboard/connect/status', { method: 'POST', validate: isAccountReply })
    setAccount(response.account)
    await refreshConnect()
    if (connectError.value) throw connectError.value
    return true
  } catch (error) {
    errorMessage.value = getErrorMessage(error, t('cms.stripe_connect_status_could_not_be_refreshed'))
    return false
  }
}

onMounted(() => {
  let checkedStatus = false
  watch(connectPending, async (pending) => {
    if (pending || connectError.value || checkedStatus) return
    checkedStatus = true
    // Stripe's own state is asked for whenever setup is still open, not on a button: the status is read, not managed.
    if (account.value?.stripe_account_id && (route.query.stripe_connect === 'returned' || account.value.status !== 'ready')) {
      if (!await refreshStatus()) return
      if (route.query.stripe_connect === 'returned') {
        const query = { ...route.query }
        delete query.stripe_connect
        await router.replace({ query })
      }
    }
  }, { immediate: true })
})
</script>
