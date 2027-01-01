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
      <div v-if="form.voucher_code" class="flex items-center justify-between gap-3">
        <p role="status" class="text-sm font-medium">{{ t('gift_vouchers.applied') }}<template v-if="amountApplied"> · {{ amountApplied }}</template></p>
        <button type="button" class="py-2 text-sm underline" @click="removeVoucher">{{ t('gift_vouchers.remove') }}</button>
      </div>
      <template v-else>
        <UFormField :label="t('gift_vouchers.code')">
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
        {{ loading ? t('site.experience_detail.processing') : (!voucherCoversCheckout && submitText) || t('site.experience_detail.confirm_booking') }}
      </TenantButton>
    </div>
  </form>
</template>

<script setup lang="ts">
import PhoneInput from '~/components/PhoneInput.vue'
import FormQuestionFields from '~/components/forms/FormQuestionFields.vue'
import type { CountryCode } from '~/utils/phone'
import type { FormQuestion } from '~/shared/form-questions'
import type { CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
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
  voucher_code?: string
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
  voucher?: { product_id: string; location_id: string | null; currency: CurrencyCode; due_now_minor: number; unit_amount: number; fixed_covers_booking?: boolean }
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
const { code, lookup } = useGiftVoucher()
const voucherDraft = ref(form.value.voucher_code ?? code.value)
const voucherError = ref('')
const checkingVoucher = ref(false)
const amountApplied = ref('')
const voucherCoversCheckout = ref(false)
const voucherTerms = computed(() => props.voucher ? JSON.stringify(props.voucher) : null)
watch(voucherTerms, removeVoucher)
onMounted(() => {
  if (!form.value.voucher_code) return
  removeVoucher()
  void applyVoucher()
})
function removeVoucher() {
  form.value.voucher_code = undefined
  amountApplied.value = ''
  voucherCoversCheckout.value = false
  voucherError.value = ''
}
async function applyVoucher() {
  const terms = props.voucher
  const requested = voucherDraft.value.trim()
  if (!terms || checkingVoucher.value || !requested) return
  checkingVoucher.value = true
  voucherError.value = ''
  try {
    const credit = await lookup(requested)
    if (credit.balance <= 0 || credit.currency !== terms.currency || credit.location_id !== terms.location_id ||
        (credit.eligible_product_id && credit.eligible_product_id !== terms.product_id)) {
      throw new Error(t('gift_vouchers.unavailable'))
    }
    if (voucherTerms.value !== JSON.stringify(terms)) return
    const available = credit.eligible_product_id ? terms.unit_amount : credit.balance
    amountApplied.value = formatMinorAmount(credit.eligible_product_id ? available : Math.min(available, terms.due_now_minor), terms.currency, locale.value)
    voucherCoversCheckout.value = credit.eligible_product_id ? terms.fixed_covers_booking === true : available >= terms.due_now_minor
    form.value.voucher_code = requested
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
