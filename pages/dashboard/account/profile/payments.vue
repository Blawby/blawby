<template>
  <!--
    The account's payments: every payment and refund, newest first, the current
    year headed Completed and past years by their number; each line carries the
    place's picture, what and when, and the amount, and opens its record.
  -->
  <DashboardLeafPanel id="account-payments" :title="$t('cms.payments')" :footer="false">
    <!-- Memberships first: each renews on Stripe until it is cancelled, and Manage opens that business's Stripe page for the card, invoices and cancelling. -->
    <UAlert v-if="membershipsError" class="mb-6" color="error" :title="$t('cms.memberships_could_not_be_loaded')" :description="getErrorMessage(membershipsError, $t('cms.memberships_request_failed'))" />
    <section v-else-if="memberships.length" class="mb-8" data-testid="account-memberships">
      <h2 class="text-xl font-semibold text-highlighted">{{ $t('cms.memberships') }}</h2>
      <div class="mt-4 space-y-4">
        <div v-for="membership in memberships" :key="membership.id" class="flex items-center gap-4" :data-testid="`account-membership-${membership.id}`">
          <img src="/images/empty-states/memberships.webp" alt="" width="64" height="64" loading="lazy" decoding="async" class="size-16 shrink-0 object-contain">
          <span class="min-w-0 flex-1">
            <span class="block text-base font-medium text-highlighted">{{ membership.title }}</span>
            <span class="block truncate text-sm text-muted">{{ membership.organization_name }} · {{ membership.terms }}</span>
            <span class="block truncate text-sm text-muted">{{ membershipLine(membership) }}</span>
          </span>
          <UButton v-if="membership.state !== 'ended'" color="neutral" variant="outline" :label="$t('cms.manage')" :loading="opening === membership.id" @click="manage(membership.id)" />
        </div>
      </div>
      <UAlert v-if="manageError" class="mt-4" color="error" variant="soft" :description="manageError" />
    </section>
    <UAlert v-if="error" color="error" :title="$t('cms.payments_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.payments_request_failed'))" />
    <template v-else-if="years.length">
      <section v-for="year in years" :key="year.label" class="mb-8">
        <h2 class="text-xl font-semibold text-highlighted">{{ year.label }}</h2>
        <div class="mt-4 space-y-6">
          <NuxtLink v-for="entry in year.entries" :key="entry.id" :to="entry.to" class="flex items-center gap-4" :data-testid="`account-payment-${entry.id}`">
            <span class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-elevated">
              <img v-if="entry.image_url" :src="entry.image_url" alt="" class="size-full object-cover" loading="lazy">
              <img v-else src="/images/empty-states/payments.webp" alt="" width="64" height="64" loading="lazy" decoding="async" class="size-full object-contain p-1">
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-base font-medium text-highlighted">{{ paymentHeadline(entry, locale) }}</span>
              <span class="block truncate text-sm text-muted">{{ entry.organization_name }}</span>
              <span class="block truncate text-sm text-muted">{{ paymentWhenLabel(entry, locale) }}</span>
            </span>
            <span class="shrink-0 text-right">
              <span class="block text-base font-medium tabular-nums text-highlighted">{{ paymentMoney(entry.amount, entry.currency, locale) }}</span>
              <span class="block text-sm text-muted">{{ entry.currency }}</span>
            </span>
            <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
          </NuxtLink>
        </div>
      </section>
      <UButton v-if="shown < entries.length" color="neutral" variant="soft" size="lg" class="w-full justify-center" :label="$t('cms.show_more')" @click="shown += PAGE" />
    </template>
    <DashboardEmptyState v-else-if="data && !membershipsError" illustration="/images/empty-states/payments.webp" icon="i-lucide-receipt" :title="$t('cms.no_payments_yet')" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { isBuyerPaymentEntry, type BuyerPaymentEntry } from '~/shared/account-activity'
import { paymentMoney } from '~/shared/payment-display'
import { paymentHeadline, paymentWhenLabel, paymentYearLabel } from '~/shared/account-screen'
import { membershipStateLabels, type Membership } from '~/shared/memberships'
import { formatCalendarDate } from '~/utils/timezone'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.payments_blawby'), robots: 'noindex, nofollow' })

const PAGE = 10
const { locale } = useI18n()
const shown = ref(PAGE)
const session = authClient.useSession()
const { data, error } = await useAsyncData(
  () => `account-payments:${session.value.data?.user.id}`,
  () => applicationFetch<{ entries: BuyerPaymentEntry[] }>('/api/account/payments', { validate: (value): value is { entries: BuyerPaymentEntry[] } => isRecord(value) && Array.isArray(value.entries) && value.entries.every(isBuyerPaymentEntry) }),
)
const entries = computed(() => data.value?.entries ?? [])

type AccountMembership = Membership & { organization_name: string }
const { data: membershipData, error: membershipsError } = await useAsyncData(
  () => `account-memberships:${session.value.data?.user.id}`,
  () => applicationFetch<{ memberships: AccountMembership[] }>('/api/account/memberships', { validate: (value): value is { memberships: AccountMembership[] } => isRecord(value) && Array.isArray(value.memberships) }),
)
const memberships = computed(() => membershipData.value?.memberships ?? [])
const day = (at: string) => formatCalendarDate(at.slice(0, 10), locale.value, { month: 'short', day: 'numeric', year: 'numeric' })
function membershipLine(membership: AccountMembership) {
  const state = membershipStateLabels(registryLocale.value)[membership.state]
  if (membership.state === 'ended') return membership.ended_at ? `${state} ${day(membership.ended_at)}` : state
  if (!membership.current_period_end) return state
  return `${state} · ${membership.state === 'cancelling' ? 'Access until' : membership.state === 'payment_failed' ? 'Update your card; payment was due' : 'Next payment'} ${day(membership.current_period_end)}`
}
const opening = ref<string | null>(null)
const manageError = ref('')
async function manage(id: string) {
  opening.value = id
  manageError.value = ''
  try {
    const { url } = await applicationFetch<{ url: string }>(`/api/account/memberships/${encodeURIComponent(id)}/portal`, {
      method: 'POST', body: { return_path: '/dashboard/account/profile/payments' },
      validate: (value): value is { url: string } => isRecord(value) && typeof value.url === 'string' && value.url.startsWith('https://billing.stripe.com/'),
    })
    window.location.assign(url)
  } catch (cause) {
    manageError.value = getErrorMessage(cause, t('cms.the_membership_could_not_be_opened'))
    opening.value = null
  }
}
const years = computed(() => {
  const groups = new Map<string, BuyerPaymentEntry[]>()
  for (const entry of entries.value.slice(0, shown.value)) {
    const label = paymentYearLabel(entry, undefined, locale.value)
    groups.set(label, [...(groups.get(label) ?? []), entry])
  }
  return [...groups].map(([label, list]) => ({ label, entries: list }))
})
</script>
