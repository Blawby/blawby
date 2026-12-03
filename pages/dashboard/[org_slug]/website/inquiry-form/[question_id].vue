<template>
  <!-- One question's independent decisions, each a row that opens its own leaf. -->
  <DashboardIndexPanel id="form-question" :title="question?.label ?? $t('cms.question')" :auto-open="groups[0]?.items[0]?.to ?? null">
    <UAlert v-if="owner.error.value || removeError" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="owner.error.value ?? removeError ?? ''" />
    <EditorNavigationList v-if="question" :groups="groups" :active-item="level.child.value" @act="remove" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">


import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { useFormQuestionsOwner } from '~/composables/useFormQuestionsOwner'
import { isChoiceQuestionType } from '~/shared/form-questions'
import { FORM_QUESTION_TYPE_LABELS } from '~/utils/form-question-editing'
import { getErrorMessage } from '~/utils/errors'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const owner = await useFormQuestionsOwner()
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const questionId = computed(() => String(route.params.question_id))
const question = computed(() => owner.questions.value?.find(candidate => candidate.id === questionId.value) ?? null)
const removeError = ref<string | null>(null)
const removing = ref(false)
const to = (concern: string) => router.resolve({ path: `${level.path.value}/${concern}`, query: route.query }).fullPath
const groups = computed<EditorNavigationGroup[]>(() => {
  const saved = question.value
  return saved ? [
  { id: 'question', items: [
    { id: 'question', get label() { return t('cms.question') }, summary: saved.label, to: to('question') },
    { id: 'help-text', get label() { return t('cms.help_text') }, get summary() { return saved.help_text ?? t('cms.not_set') }, placeholder: !saved.help_text, to: to('help-text') },
    { id: 'answers', get label() { return t('cms.answers') }, summary: isChoiceQuestionType(saved.type) ? `${FORM_QUESTION_TYPE_LABELS(presentationLocale.value)[saved.type].label} · ${saved.choices.map(choice => choice.label).join(', ')}` : FORM_QUESTION_TYPE_LABELS(presentationLocale.value)[saved.type].label, to: to('answers') },
    { id: 'required', get label() { return t('cms.required') }, get summary() { return saved.required ? owner.requiredDescription : t('cms.optional') }, to: to('required') },
  ] },
  { id: 'remove', items: [{ id: 'remove', get label() { return t('cms.remove_question') }, get summary() { return t('cms.answers_already_given_are_kept') }, icon: 'i-lucide-trash-2', action: {} }] },
] : []
})

// A question this form does not ask is not a page. Saved questions are read before this renders.
watchEffect(() => {
  if (level.mode.value === 'yield' || removing.value) return
  if (owner.questions.value && !question.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})

async function remove(id: string) {
  if (id !== 'remove' || !owner.questions.value || removing.value) return
  removing.value = true
  removeError.value = null
  try {
    await owner.write(owner.questions.value.filter(candidate => candidate.id !== questionId.value))
    await navigateTo(level.to.value ?? '/', { replace: true })
  } catch (error) {
    removeError.value = getErrorMessage(error, t('cms.the_question_could_not_be_removed'))
    removing.value = false
  }
}
</script>
