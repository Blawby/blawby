import type { ComputedRef } from 'vue'
import { websiteSettingsKey } from '~/composables/useTenantPageDraft'
import { getErrorMessage } from '~/utils/errors'
import type { FormQuestion } from '~/shared/form-questions'
import type { FormQuestionWrite } from '~/utils/form-question-editing'

/**
 * The three records that hold a form's questions. The Questions screens are one
 * set of files mounted beneath each of them (`build/form-question-routes.ts`),
 * and the route's `formQuestions` meta names which one a mount edits.
 */
export type FormQuestionsOwnerKind = 'inquiry' | 'stay'

export interface FormQuestionsOwner {
  /** Which form this is among every form the organization has, as the copy sheet names its sources: `inquiry`, `booking:<product>`, `stay:<product>`. */
  key: string
  title: string
  lead: string
  /** What the Required switch means for this form. */
  requiredDescription: string
  questions: ComputedRef<FormQuestion[] | null>
  error: ComputedRef<string | null>
  /** Where the questions' translated wording is stored: the owner's resource and its field. */
  localization: ComputedRef<{ organizationId: string; resourceType: 'organization' | 'product'; resourceId: string; field: string; label: string } | null>
  /** Replaces the whole list over the revision this owner last read, then re-reads the owner. Throws what the writer refused. */
  write: (questions: readonly FormQuestionWrite[]) => Promise<void>
}

export async function useFormQuestionsOwner(): Promise<FormQuestionsOwner> {
  const route = useRoute()
  const kind = route.meta.formQuestions as FormQuestionsOwnerKind | undefined
  if (kind === 'inquiry') {
    // The inquiry questions are a field of the website settings: read and replaced through the one settings operation.
    const dashboardApi = useDashboardApi()
    const organizationId = useDashboardOrganizationId()
    const slug = String(route.params.org_slug)
    type Settings = { settings: { inquiry_questions: FormQuestion[]; inquiry_questions_revision: string } }
    const validate = (value: unknown): value is Settings => isRecord(value) && isRecord(value.settings) && Array.isArray(value.settings.inquiry_questions) && typeof value.settings.inquiry_questions_revision === 'string'
    const { data, error, refresh } = await useAsyncData(`inquiry-questions:${organizationId}`, () => dashboardApi<Settings>('/api/dashboard/settings', { validate }))
    return {
      key: 'inquiry',
      title: 'Inquiry form',
      lead: 'Asked after name, email and phone when someone sends a message from your website. Messages already sent keep the answers they gave.',
      requiredDescription: 'Visitors can’t send a message without answering',
      questions: computed(() => data.value?.settings.inquiry_questions ?? null),
      error: computed(() => error.value ? getErrorMessage(error.value, 'The inquiry form could not be loaded.') : null),
      localization: computed(() => ({ organizationId, resourceType: 'organization', resourceId: organizationId, field: 'inquiry_questions', label: 'Inquiry form' })),
      write: async (questions) => {
        if (!data.value) throw new Error('Read the website settings before editing the inquiry form.')
        await dashboardApi('/api/dashboard/settings', { method: 'PATCH', body: { inquiry_questions: questions, expected_inquiry_questions_revision: data.value.settings.inquiry_questions_revision }, validate })
        await Promise.all([refresh(), refreshNuxtData(websiteSettingsKey(slug))])
      },
    }
  }
  if (kind === 'stay') {
    const dashboardApi = useDashboardApi()
    const organizationId = useDashboardOrganizationId()
    const productId = String(route.params.product_id)
    const url = `/api/editor/organizations/${encodeURIComponent(organizationId)}/products/${encodeURIComponent(productId)}`
    type Read = { product: { id: string; name: string; stay: { questions: FormQuestion[]; questions_revision: string } | null } }
    const validate = (value: unknown): value is Read => isRecord(value) && isRecord(value.product) && typeof value.product.id === 'string' && typeof value.product.name === 'string'
      && (value.product.stay === null || isRecord(value.product.stay) && Array.isArray(value.product.stay.questions) && typeof value.product.stay.questions_revision === 'string')
    const { data, error, refresh } = await useAsyncData(`stay-questions:${productId}`, () => dashboardApi<Read>(url, { validate }))
    return {
      key: `stay:${productId}`,
      title: 'Questions',
      lead: 'Asked after name, email and phone when a guest books this home. Stays already booked keep the answers they gave.',
      requiredDescription: 'Guests can’t book without answering',
      questions: computed(() => data.value?.product.stay?.questions ?? null),
      error: computed(() => error.value ? getErrorMessage(error.value, 'The questions could not be loaded.') : null),
      localization: computed(() => data.value ? { organizationId, resourceType: 'product', resourceId: productId, field: 'questions', label: data.value.product.name } : null),
      write: async (questions) => {
        const stay = data.value?.product.stay
        if (!stay) throw new Error('Read the saved product before editing its questions.')
        await dashboardApi(url, { method: 'PATCH', body: { stay: { questions, expected_questions_revision: stay.questions_revision } }, validate: (value: unknown): value is { success: true } => isRecord(value) && value.success === true })
        await refresh()
      },
    }
  }
  throw new Error(`Questions are mounted at ${route.path} without the record that owns them`)
}
