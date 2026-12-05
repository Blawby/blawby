import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
import type { FormQuestion, FormQuestionType } from '~/shared/form-questions'

/** A question as the editor sends it: a new question or choice has no ID yet, and the writer gives it one. */
export type FormQuestionWrite = Omit<FormQuestion, 'id' | 'choices'> & { id?: string; choices: Array<{ id?: string; label: string }> }

export const FORM_QUESTION_TYPE_LABELS = useMemoize((locale: string = 'en'): Record<FormQuestionType, { label: string; icon: string }> => ({
  short_text: { label: platformText(locale, 'cms_metadata.form.short_answer'), icon: 'i-lucide-text-cursor-input' },
  long_text: { label: platformText(locale, 'cms_metadata.form.paragraph'), icon: 'i-lucide-align-left' },
  single_choice: { label: platformText(locale, 'cms_metadata.form.one_choice'), icon: 'i-lucide-circle-dot' },
  multiple_choice: { label: platformText(locale, 'cms_metadata.form.any_of_several'), icon: 'i-lucide-list-checks' },
  yes_no: { label: platformText(locale, 'cms_metadata.form.yes_or_no'), icon: 'i-lucide-toggle-right' },
}), { getKey: (locale: string = 'en') => locale })

/** The index row's preview of a whole form: "4 questions · 3 required". */
export function formQuestionsSummary(questions: readonly FormQuestion[], locale: string = 'en'): string {
  if (!questions.length) return platformText(locale, 'cms_metadata.form.no_questions')
  const required = questions.filter(question => question.required).length
  return required
    ? platformText(locale, 'cms_metadata.form.count_question_required_required_count_questions_required_required', { count: questions.length, required })
    : platformText(locale, 'cms_metadata.form.count_question_count_questions', { count: questions.length })
}

/** How a guest answers one question, as its rows preview it: "One choice from 4". */
export function formQuestionAnswerSummary(question: Pick<FormQuestion, 'type' | 'choices'>, locale: string = 'en'): string {
  if (question.type === 'single_choice') return platformText(locale, 'cms_metadata.form.one_choice_from_count', { count: question.choices.length })
  if (question.type === 'multiple_choice') return platformText(locale, 'cms_metadata.form.any_of_count', { count: question.choices.length })
  return FORM_QUESTION_TYPE_LABELS(locale)[question.type].label
}

export function formQuestionRowSummary(question: FormQuestion, locale: string = 'en'): string {
  return question.required
    ? platformText(locale, 'cms_metadata.form.answer_required', { answer: formQuestionAnswerSummary(question, locale) })
    : platformText(locale, 'cms_metadata.form.answer_optional', { answer: formQuestionAnswerSummary(question, locale) })
}

/** Another form's question as a new one here: the writer gives it and its options IDs of their own. */
export function formQuestionCopy(question: FormQuestion): FormQuestionWrite {
  return { label: question.label, help_text: question.help_text, type: question.type, required: question.required, choices: question.choices.map(choice => ({ label: choice.label })) }
}
