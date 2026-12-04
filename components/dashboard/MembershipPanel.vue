<template>
  <!--
    A member's membership, as Stripe has it now: its price, whether it is
    active, cancelling, failing to collect or ended, the next payment or the
    last day of access, every payment it made, and the business's two ways to
    end it. Stripe renews it and retries a failed card; nothing here charges.
  -->
  <UAlert v-if="!membership" color="error" variant="soft" :description="error" />
  <div v-else class="space-y-4" data-testid="membership-panel">
    <div>
      <p class="text-base font-semibold text-highlighted">{{ membership.title }}</p>
      <p class="text-sm text-muted">{{ membership.terms }}</p>
    </div>
    <UAlert v-if="error" color="error" variant="soft" :description="error" />
    <dl class="space-y-2 text-sm">
      <div class="flex justify-between gap-4"><dt class="text-muted">{{ $t('cms.status') }}</dt><dd class="font-medium text-highlighted" data-testid="membership-state">{{ membershipStateLabels(registryLocale)[membership.state] }}</dd></div>
      <div v-if="membership.member_name" class="flex justify-between gap-4"><dt class="text-muted">{{ $t('cms.member') }}</dt><dd class="text-highlighted">{{ membership.member_name }}</dd></div>
      <div class="flex justify-between gap-4"><dt class="text-muted">{{ $t('cms.joined') }}</dt><dd class="text-highlighted">{{ day(membership.started_at) }}</dd></div>
      <div v-if="membership.current_period_end" class="flex justify-between gap-4">
        <dt class="text-muted">{{ membership.state === 'cancelling' ? $t('cms.access_until') : membership.state === 'payment_failed' ? $t('cms.payment_was_due') : $t('cms.next_payment') }}</dt>
        <dd class="text-highlighted">{{ day(membership.current_period_end) }}</dd>
      </div>
      <div v-if="membership.ended_at" class="flex justify-between gap-4"><dt class="text-muted">{{ $t('cms.ended') }}</dt><dd class="text-highlighted">{{ day(membership.ended_at) }}</dd></div>
    </dl>
    <div>
      <p class="text-sm font-medium text-highlighted">{{ $t('cms.payments') }}</p>
      <ul class="mt-2 space-y-1">
        <li v-for="payment in membership.payments" :key="payment.id">
          <NuxtLink :to="paymentPath(payment.id)" class="flex justify-between gap-4 py-1 text-sm">
            <span class="text-muted">{{ payment.period_start && payment.period_end ? `${day(payment.period_start)} – ${day(payment.period_end)}` : day(payment.created_at) }}</span>
            <span class="text-highlighted">{{ money(payment.amount) }}<template v-if="payment.refunded_amount"> {{ $t('cms.refunded_value_1_2cf2b7', { value_1: money(payment.refunded_amount) }) }}</template></span>
          </NuxtLink>
        </li>
      </ul>
    </div>
    <div v-if="manage && (membership.state === 'active' || membership.state === 'payment_failed' || membership.state === 'cancelling')" class="space-y-2 border-t border-default pt-4">
      <UButton v-if="membership.state !== 'cancelling'" block color="neutral" variant="outline" :label="$t('cms.cancel_at_the_end_of_the_period')" :loading="busy === 'at_period_end'" :disabled="busy !== null" data-testid="membership-cancel-period-end" @click="confirming = 'at_period_end'" />
      <UButton block color="error" variant="soft" :label="$t('cms.end_membership_now')" :loading="busy === 'now'" :disabled="busy !== null" data-testid="membership-cancel-now" @click="confirming = 'now'" />
    </div>
    <UModal :open="confirming !== null" portal="body" :title="confirming === 'now' ? $t('cms.end_this_membership_now') : $t('cms.cancel_at_the_end_of_the_period_63959d')" @update:open="value => { if (!value) confirming = null }">
      <template #body>
        <p class="text-sm text-muted">
          <template v-if="confirming === 'now'">{{ $t('cms.access_ends_today_and_no_more_payments_are_taken_what_was_already') }}</template>
          <template v-else>{{ $t('cms.no_more_payments_are_taken_value_1_keeps_access_until_value_2', { value_1: membership.member_name ?? $t('cms.the_member'), value_2: membership.current_period_end ? day(membership.current_period_end) : $t('cms.the_end_of_the_period') }) }}</template>
        </p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="$t('cms.keep_it')" @click="confirming = null" />
          <UButton :color="confirming === 'now' ? 'error' : 'primary'" :label="confirming === 'now' ? $t('cms.end_now') : $t('cms.cancel_at_period_end')" data-testid="membership-cancel-confirm" @click="cancel(confirming!)" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import { membershipStateLabels, type Membership } from '~/shared/memberships'
import { formatMinorAmount } from '~/shared/prices'
import type { CurrencyCode } from '~/shared/currencies'
import { formatCalendarDate } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
const { t } = useI18n()


const props = defineProps<{ membershipId: string; manage: boolean }>()
const dashboardApi = useDashboardApi()
const route = useRoute()
const membership = ref<Membership | null>(null)
const error = ref('')
const isMembership = (value: unknown): value is { membership: Membership } => isRecord(value) && isRecord(value.membership) && typeof value.membership.id === 'string'
try {
  membership.value = (await dashboardApi(`/api/dashboard/memberships/${encodeURIComponent(props.membershipId)}`, { validate: isMembership })).membership
} catch (cause) { error.value = getErrorMessage(cause, t('cms.the_membership_could_not_be_loaded')) }

const day = (at: string) => formatCalendarDate(at.slice(0, 10), registryLocale.value, { month: 'short', day: 'numeric', year: 'numeric' })
const money = (amount: number) => membership.value ? formatMinorAmount(amount, membership.value.currency as CurrencyCode) : ''
const paymentPath = (paymentId: string) => `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/bookings/payment/${encodeURIComponent(paymentId)}`

const confirming = ref<'at_period_end' | 'now' | null>(null)
const busy = ref<'at_period_end' | 'now' | null>(null)
async function cancel(when: 'at_period_end' | 'now') {
  confirming.value = null
  busy.value = when
  error.value = ''
  try {
    membership.value = (await dashboardApi(`/api/dashboard/memberships/${encodeURIComponent(props.membershipId)}/cancel`, { method: 'POST', body: { when }, validate: isMembership })).membership
  } catch (cause) { error.value = getErrorMessage(cause, t('cms.the_membership_could_not_be_cancelled')) }
  finally { busy.value = null }
}

const { locale: registryLocale } = useI18n()
</script>
