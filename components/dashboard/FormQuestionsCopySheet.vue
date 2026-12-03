<template>
  <DashboardListItemDialog
    v-model:open="open"
    :title="$t('cms.copy_questions')"
    :saving="saving"
    :save-disabled="!chosen || saving"
    :save-label="chosen ? $t('cms.copy_value_1_value_2', { value_1: chosen.questions.length, value_2: chosen.questions.length === 1 ? $t('cms.question_1f5087') : $t('cms.questions_17d5ef') }) : $t('cms.copy')"
    :error="error"
    @save="copy"
  >
    <p class="text-sm text-muted">{{ $t('cms.adds_a_copy_of_another_form_s_questions_after_these_later_edits') }}</p>
    <DashboardContentLoading v-if="loading" :label="$t('cms.loading_your_forms')" />
    <URadioGroup v-else-if="sources.length" v-model="chosenKey" :items="sources.map(source => ({ value: source.key, label: source.label, description: source.description }))" variant="card" color="neutral" :aria-label="$t('cms.copy_from')" />
    <p v-else-if="!error" class="text-sm text-muted">{{ $t('cms.no_other_form_has_questions_yet') }}</p>
    <template #actions><UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" :disabled="saving" @click="open = false" /></template>
  </DashboardListItemDialog>
</template>

<script setup lang="ts">


import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import type { FormQuestionsOwner } from '~/composables/useFormQuestionsOwner'
import type { Product } from '~/server/types/products'
import type { FormQuestion } from '~/shared/form-questions'
import { formQuestionCopy, formQuestionsSummary } from '~/utils/form-question-editing'
import { getErrorMessage } from '~/utils/errors'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


const props = defineProps<{ owner: FormQuestionsOwner }>()
const open = defineModel<boolean>('open', { default: false })
interface Source { key: string; label: string; description: string; questions: FormQuestion[] }

const dashboardApi = useDashboardApi()
const organizationId = useDashboardOrganizationId()
const sources = ref<Source[]>([])
const chosenKey = ref<string | undefined>()
const chosen = computed(() => sources.value.find(source => source.key === chosenKey.value) ?? null)
const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)

// The organization's other forms are read when the sheet opens, so it offers what they ask now.
watch(open, async (isOpen) => {
  if (!isOpen) return
  chosenKey.value = undefined
  error.value = null
  loading.value = true
  try {
    const [settings, catalog] = await Promise.all([
      dashboardApi<{ settings: { inquiry_questions: FormQuestion[] } }>('/api/dashboard/settings', { validate: (value: unknown): value is { settings: { inquiry_questions: FormQuestion[] } } => isRecord(value) && isRecord(value.settings) && Array.isArray(value.settings.inquiry_questions) }),
      dashboardApi<{ products: Product[] }>(`/api/editor/organizations/${organizationId}/products`, { validate: (value: unknown): value is { products: Product[] } => isRecord(value) && Array.isArray(value.products) }),
    ])
    sources.value = [
      { key: 'inquiry', get label() { return t('cms.website_inquiry_form') }, description: formQuestionsSummary(settings.settings.inquiry_questions, presentationLocale.value), questions: settings.settings.inquiry_questions },
      ...catalog.products.flatMap(({ id, name, booking, stay }) => [
        ...(booking ? [{ key: `booking:${id}`, label: name, get description() { return t('cms.booking_value_1', { value_1: formQuestionsSummary(booking.questions, presentationLocale.value) }) }, questions: booking.questions }] : []),
        ...(stay ? [{ key: `stay:${id}`, label: name, get description() { return t('cms.home_value_1', { value_1: formQuestionsSummary(stay.questions, presentationLocale.value) }) }, questions: stay.questions }] : []),
      ]),
    ].filter(source => source.key !== props.owner.key && source.questions.length)
  } catch (failure) {
    error.value = getErrorMessage(failure, t('cms.your_other_forms_could_not_be_read'))
  } finally {
    loading.value = false
  }
})

async function copy() {
  if (!chosen.value || saving.value) return
  saving.value = true
  error.value = null
  try {
    const existing = props.owner.questions.value
    if (!existing) throw new Error(t('cms.read_this_form_s_questions_before_copying_into_it'))
    await props.owner.write([...existing, ...chosen.value.questions.map(formQuestionCopy)])
    open.value = false
  } catch (failure) {
    error.value = getErrorMessage(failure, t('cms.the_questions_could_not_be_copied'))
  } finally {
    saving.value = false
  }
}
</script>
