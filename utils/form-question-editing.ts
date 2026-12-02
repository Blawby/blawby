import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
import { isChoiceQuestionType, type FormQuestion, type FormQuestionType } from '~/shared/form-questions'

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

/** One option as the editor holds it: `key` keeps its row while it is renamed; `id` is the saved choice it edits. */
export interface FormQuestionChoiceDraft { key: string; id?: string; label: string }

/** One question as a screen edits it, before it is written. */
export interface FormQuestionDraft { id?: string; label: string; help_text: string; type: FormQuestionType; required: boolean; choices: FormQuestionChoiceDraft[] }

export function formQuestionDraft(question?: FormQuestion): FormQuestionDraft {
  if (!question) return { label: '', help_text: '', type: 'short_text', required: false, choices: [] }
  return { id: question.id, label: question.label, help_text: question.help_text ?? '', type: question.type, required: question.required, choices: question.choices.map(choice => ({ key: choice.id, id: choice.id, label: choice.label })) }
}

/** What stops a draft being saved, in the words its screen shows; null when it can be. */
export function formQuestionDraftProblem(draft: FormQuestionDraft, locale: string = 'en'): string | null {
  if (!draft.label.trim()) return platformText(locale, 'cms_metadata.form.enter_the_question')
  if (isChoiceQuestionType(draft.type)) {
    if (draft.choices.some(choice => !choice.label.trim())) return platformText(locale, 'cms_metadata.form.name_each_option_or_remove_it')
    if (draft.choices.length < 2) return platformText(locale, 'cms_metadata.form.add_at_least_two_options')
  }
  return null
}

export function formQuestionFromDraft(draft: FormQuestionDraft): FormQuestionWrite {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    label: draft.label.trim(), help_text: draft.help_text.trim() || null, type: draft.type, required: draft.required,
    choices: isChoiceQuestionType(draft.type) ? draft.choices.map(choice => ({ ...(choice.id ? { id: choice.id } : {}), label: choice.label.trim() })) : [],
  }
}

/** Another form's question as a new one here: the writer gives it and its options IDs of their own. */
export function formQuestionCopy(question: FormQuestion): FormQuestionWrite {
  return { label: question.label, help_text: question.help_text, type: question.type, required: question.required, choices: question.choices.map(choice => ({ label: choice.label })) }
}
