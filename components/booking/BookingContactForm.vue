<template>
  <form @submit.prevent="submit" class="booking-contact-form space-y-4">
    <div>
      <label for="booking-name" class="block text-sm font-medium text-default mb-1">{{ t('site.experience_detail.full_name') }}</label>
      <input 
        id="booking-name"
        v-model="form.name"
        type="text"
        required
        class="w-full rounded-lg border border-(--kc-field-border) bg-default px-3.5 py-2.5 text-base text-default placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary"
      />
    </div>

    <div>
      <label for="booking-email" class="block text-sm font-medium text-default mb-1">{{ t('site.experience_detail.email_address') }}</label>
      <input 
        id="booking-email"
        v-model="form.email"
        type="email"
        required
        class="w-full rounded-lg border border-(--kc-field-border) bg-default px-3.5 py-2.5 text-base text-default placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary"
      />
    </div>

    <div>
      <label for="booking-phone" class="block text-sm font-medium text-default mb-1">{{ t('site.experience_detail.phone_number') }} <span v-if="!phoneRequired" class="text-muted font-normal">({{ t('site.experience_detail.optional') }})</span></label>
      <PhoneInput
        id="booking-phone"
        v-model="form.phone"
        v-model:country="form.phoneCountry"
        :default-country="defaultCountry"
        :required="phoneRequired"
        :disabled="loading"
      />
    </div>

    <p v-if="questionsNotice" role="status" class="rounded-lg border border-default bg-muted p-3 text-sm text-highlighted" data-testid="booking-questions-notice">{{ questionsNotice }}</p>
    <FormQuestionFields v-model="form.answers" :questions="questions" :errors="{ ...localAnswerErrors, ...answerErrors }" :disabled="loading" />

    <div>
      <label for="booking-notes" class="block text-sm font-medium text-default mb-1">{{ t('site.experience_detail.special_requests') }} <span class="text-muted font-normal">({{ t('site.experience_detail.optional') }})</span></label>
      <textarea 
        id="booking-notes"
        v-model="form.notes"
        rows="3"
        class="w-full rounded-lg border border-(--kc-field-border) bg-default px-3.5 py-2.5 text-base text-default placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary resize-none"
      ></textarea>
    </div>

    <div v-if="voucher" class="space-y-2">
      <section v-if="checkout" role="status" class="space-y-2 rounded-lg border border-default p-4" data-voucher-summary>
        <h3 class="text-sm font-semibold text-highlighted">{{ t('payment.price_details') }}</h3>
        <dl class="space-y-2 text-sm">
          <div class="flex justify-between gap-4"><dt>{{ voucher.title }}</dt><dd class="tabular-nums">{{ money(checkout.due_minor) }}</dd></div>
          <div class="flex justify-between gap-4"><dt>{{ t('gift_vouchers.paid_by_voucher') }}</dt><dd class="tabular-nums">{{ money(-checkout.voucher_minor) }}</dd></div>
          <div v-if="checkout.tax_minor" class="flex justify-between gap-4"><dt>{{ t('payment.tax') }}</dt><dd class="tabular-nums">{{ money(checkout.tax_minor) }}</dd></div>
          <div class="flex justify-between gap-4 border-t border-default pt-2 font-semibold"><dt>{{ t('payment.total') }} <span class="underline">{{ checkout.currency }}</span></dt><dd class="tabular-nums">{{ money(checkout.card_minor) }}</dd></div>
        </dl>
        <p v-if="checkout.tax_included_minor" class="text-xs text-muted">{{ t('payment.tax_included', { amount: money(checkout.tax_included_minor) }) }}</p>
        <button type="button" class="py-2 text-sm underline" @click="removeVoucher">{{ t('gift_vouchers.remove') }}</button>
      </section>
      <template v-else>
        <UFormField :label="t('gift_vouchers.code')" :ui="{ label: 'text-default' }">
          <div class="flex items-center gap-2">
            <UInput v-model="voucherDraft" autocomplete="off" maxlength="40" class="min-w-0 flex-1" />
            <TenantButton type="button" variant="outline" :loading="checkingVoucher" :disabled="!voucherDraft.trim() || checkingVoucher" @click="applyVoucher">{{ t('gift_vouchers.apply') }}</TenantButton>
          </div>
        </UFormField>
        <p v-if="voucherError" role="alert" class="text-sm text-error">{{ voucherError }}</p>
      </template>
    </div>
    <div class="space-y-3 pt-2">
      <TermsNotice v-if="showTerms || voucherCoversCheckout" />
      <TenantButton type="submit" size="lg" block :loading="loading" :disabled="loading || checkingVoucher">
        {{ loading ? t('site.experience_detail.processing') : ((!voucherCoversCheckout || showTerms) && submitText) || t('site.experience_detail.confirm_booking') }}
      </TenantButton>
    </div>
  </form>
</template>

<script setup lang="ts">
import PhoneInput from '~/components/PhoneInput.vue'
import FormQuestionFields from '~/components/forms/FormQuestionFields.vue'
import type { CountryCode } from '~/utils/phone'
import type { FormQuestion } from '~/shared/form-questions'
import type { VoucherCheckout } from '~/composables/useGiftVoucher'
import { paymentMoney } from '~/shared/payment-display'
import { getErrorMessage } from '~/utils/errors'
import { unansweredRequired, type FormAnswerDraft } from '~/utils/form-answers'

export interface ContactFormState {
  name: string
  email: string
  /** E.164, or empty when no number was given. */
  phone: string
  /** The country the guest chose for the phone field; the location's is the default. */
  phoneCountry?: CountryCode
  notes: string
  /** The gift voucher applied, with what the guest was shown it pays. */
  voucher?: { code: string; checkout: VoucherCheckout }
  /** Answers to the offering's, location's or home's own questions, by question ID. */
  answers: FormAnswerDraft
}

const form = defineModel<ContactFormState>({ required: true })
const props = withDefaults(defineProps<{
  defaultCountry?: CountryCode
  loading?: boolean
  submitText?: string
  phoneRequired?: boolean
  showTerms?: boolean
  /** The booking a gift voucher can pay toward, as the server prices it. */
  voucher?: { title: string; purchase: Record<string, unknown> }
  /** The tenant's own questions for this booking, in the visitor's language. */
  questions?: readonly FormQuestion[]
  /** Messages by question ID, from the server's refusal. */
  answerErrors?: Record<string, string>
  /** Said when the questions changed while the form was open. */
  questionsNotice?: string
}>(), {
  loading: false,
  phoneRequired: false,
  showTerms: true,
  questions: () => [],
  answerErrors: () => ({}),
  questionsNotice: '',
})
const { t, locale } = useI18n()
const { code, apply } = useGiftVoucher()
const voucherDraft = ref(form.value.voucher?.code ?? code.value)
const voucherError = ref('')
const checkingVoucher = ref(false)
const checkout = computed(() => form.value.voucher?.checkout)
const voucherCoversCheckout = computed(() => checkout.value?.card_minor === 0)
const voucherTerms = computed(() => props.voucher ? JSON.stringify(props.voucher.purchase) : null)
const money = (minor: number) => paymentMoney(minor, checkout.value!.currency, locale.value)
watch(voucherTerms, removeVoucher)
onMounted(() => {
  if (!form.value.voucher) return
  removeVoucher()
  void applyVoucher()
})
function removeVoucher() {
  form.value.voucher = undefined
  voucherError.value = ''
}
async function applyVoucher() {
  const terms = voucherTerms.value
  const requested = voucherDraft.value.trim()
  if (!props.voucher || checkingVoucher.value || !requested) return
  checkingVoucher.value = true
  voucherError.value = ''
  try {
    const applied = await apply(requested, props.voucher.purchase)
    if (voucherTerms.value === terms) form.value.voucher = { code: requested, checkout: applied }
  } catch (error) {
    voucherError.value = getErrorMessage(error, t('gift_vouchers.unavailable'))
  } finally {
    checkingVoucher.value = false
  }
}

const emit = defineEmits<{
  submit: [form: ContactFormState]
}>()

// The browser refuses to submit while the phone field is invalid, so a form
// that reaches here carries E.164 or no number.
const localAnswerErrors = ref<Record<string, string>>({})
function submit() {
  if (props.loading || checkingVoucher.value) return
  // The browser checks text and single choices; a required set of checkboxes is checked here.
  localAnswerErrors.value = unansweredRequired(props.questions, form.value.answers, t('forms.answer_required'))
  const first = props.questions.find(question => Object.hasOwn(localAnswerErrors.value, question.id))
  if (first) {
    document.querySelector<HTMLElement>(`[data-question-id="${first.id}"] input, [data-question-id="${first.id}"] textarea`)?.focus()
    return
  }
  emit('submit', { ...form.value })
}
</script>
