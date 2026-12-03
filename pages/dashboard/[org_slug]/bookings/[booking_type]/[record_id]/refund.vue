<template>
  <!-- Airbnb's host sends money from the reservation: one amount, then an explicit approval. -->
  <DashboardLeafPanel
    id="booking-refund"
    :title="$t('cms.send_a_refund')"
    :lead="payment ? $t('cms.up_to_value_1_can_be_refunded_it_comes_from_your_stripe', { value_1: paymentMoney(remaining, payment.currency, moneyLocale) }) : ''"
    :saving="preparing"
    :disabled="!amount.trim() || !note.trim()"
    :save-label="$t('cms.review_refund')"
    :error="failure"
    @save="prepare"
  >
    <UFormField v-if="payment" :label="$t('cms.amount_value_1', { value_1: payment.currency })">
      <UInput v-model="amount" inputmode="decimal" class="w-full" />
    </UFormField>
    <UFormField v-if="payment" :label="$t('cms.reason')" :hint="$t('cms.value_1_will_see_this', { value_1: b.firstName(b.booking.value?.guest_name ?? '') })">
      <UTextarea v-model="note" :rows="3" maxlength="500" class="w-full" :placeholder="$t('cms.tell_them_why_you_re_sending_this_refund')" />
    </UFormField>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { paymentMoney } from '~/shared/payment-display'
import { majorAmountToMinor } from '~/shared/prices'
const { locale: moneyLocale } = useI18n()

const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const api = useDashboardApi()
const b = inject(bookingEditorKey)!
const amount = ref('')
const note = ref('')
const preparing = ref(false)
const failure = ref('')
const payment = computed(() => b.booking.value?.payments?.find(entry => entry.payment.id === route.query.payment)?.payment ?? null)
const remaining = computed(() => payment.value ? payment.value.captured_amount - payment.value.refunded_amount : 0)
// Raised, not thrown: a nested page's setup throw leaves a blank screen (DESIGN.md).
watch(() => b.booking.value, (loaded) => { if (loaded && !payment.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.payment_not_found_on_this_booking') } })) }, { immediate: true })

async function prepare() {
  if (!payment.value || preparing.value) return
  preparing.value = true
  failure.value = ''
  try {
    const approval = await api<{ authorization_id: string }>('/api/dashboard/payments/refund', {
      method: 'POST',
      body: { action: 'prepare', payment_id: payment.value.id, amount: majorAmountToMinor(amount.value, payment.value.currency), note: note.value.trim() },
      validate: (value: unknown): value is { authorization_id: string } => isRecord(value) && typeof value.authorization_id === 'string',
    })
    await navigateTo(`/dashboard/${route.params.org_slug}/earnings/refunds/approve?id=${approval.authorization_id}`)
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.refund_could_not_be_prepared'))
  } finally {
    preparing.value = false
  }
}
</script>
