<template>
  <!-- A question: its rows are the three things it holds, each a leaf below. -->
  <DashboardIndexPanel id="organization-qa-record" :title="isNew ? newTitle : form.question || $t('cms.question')" :auto-open="navigationGroups[0]?.items.find(item => item.to)?.to ?? null" :create="firstStep">
    <template v-if="!isNew" #right>
      <DashboardResourceLocalization
        :organization-id="organizationId"
        resource-type="content_document"
        :resource-id="qaId"
        :resource-label="record?.question || 'Question'"
        :fields="qaLocalizationFields"
        :language-settings-path="organizationLocalizationSettingsPath"
      />
    </template>

    <UAlert
      v-if="loadError"
      class="mb-6"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :title="$t('cms.question_could_not_be_loaded')"
      :description="getErrorMessage(loadError, $t('cms.q_a_request_failed'))"
    />
    <UAlert
      v-if="errorMessage"
      class="mb-6"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :description="errorMessage"
    />
    <EditorNavigationList :groups="navigationGroups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script lang="ts">
import type { InjectionKey, Reactive, Ref } from 'vue'

export const SECTION_LABELS = { question: 'Question', answer: 'Answer', visibility: 'Status' } as const
export type SectionKey = keyof typeof SECTION_LABELS

/** The question's draft and the save walk its leaves commit through. */
export interface QaEditor {
  form: Reactive<{ question: string; answer: string; published: boolean }>
  saving: Ref<boolean>
  saveDisabled: Ref<boolean>
  saveLabel: Ref<string | undefined>
  errorMessage: Ref<string>
  revert: () => void
  save: () => Promise<void>
}

export const qaEditorKey = Symbol('qa-editor') as InjectionKey<QaEditor>
</script>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import DashboardResourceLocalization from '~/components/dashboard/DashboardResourceLocalization.vue'
import { getErrorMessage } from '~/utils/errors'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import { isQaResponse, isQaCreated, isQaUpdated, qaCreateBlockers, qaIndexKey, qaRecordKey, type QaRow } from '~/utils/organization-qa'
const { t } = useI18n()


// The location the URL scopes this to with `?location_id=`, or none for the whole site.
const locationScope = useLocationScope()

const route = useRoute()
const router = useRouter()
const dashboardApi = useDashboardApi()

const qaId = computed(() => String(route.params.qa_id ?? ''))
const qaPath = computed(() => `/dashboard/${String(route.params.org_slug)}/website/qa`)
const recordPath = computed(() => `${qaPath.value}/${qaId.value}`)
const sectionUrl = (section: SectionKey) => router.resolve({ path: `${recordPath.value}/${section}`, query: route.query }).fullPath
const level = useRouteLevel()

const organizationId = useDashboardOrganizationId()
const isNew = computed(() => qaId.value === 'new')
const qaEndpoint = computed(() => locationScope.value
  ? `/api/editor/organizations/${organizationId}/locations/${locationScope.value}/qa`
  : `/api/editor/organizations/${organizationId}/qa`)

const detailKey = computed(() => level.child.value)
/** With nothing open the pane still shows the first section rather than empty space. */
const openKey = computed<SectionKey>(() => (detailKey.value ?? 'question') as SectionKey)

function emptyDraft() {
  return { question: '', answer: '', published: true }
}

// Keyed to the record so the draft survives the remount between sections.
const form = useState(`qa-draft-${organizationId}-${locationScope.value ?? 'organization'}-${qaId.value}`, emptyDraft).value

const saving = ref(false)
const errorMessage = ref('')

const realtime = useDashboardInvalidations()
const indexKey = (path: string | null) => `website:${qaIndexKey(organizationId, locationScope.value, path)}`
const recordKey = computed(() => qaRecordKey(organizationId, locationScope.value, qaId.value))
const { data, error: loadError } = await useWebsiteIndexData(recordKey, async () => {
  if (isNew.value) return { qa: [] as QaRow[] }
  const path = typeof route.query.page_path === 'string' ? route.query.page_path : null
  const held = realtime.held.get(indexKey(path))
  const saved = isQaResponse(held) && held.qa.find(row => row.id === qaId.value)
  return saved ? { qa: [saved] } : await dashboardApi(qaEndpoint.value, {
    query: { id: qaId.value },
    validate: isQaResponse,
  })
})

const record = computed(() => data.value?.qa.find(row => row.id === qaId.value) ?? null)
// A question that is not there is not a page, so it 404s rather than rendering an empty editor for it.
watchEffect(() => {
  if (!isNew.value && data.value && !record.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.question_not_found') } }))
})

function loadForm(row: QaRow) {
  form.question = row.question
  form.answer = row.answer ?? ''
  form.published = row.status === 'published'
}
watch(record, (row) => { if (row) loadForm(row) }, { immediate: true })

const blockers = computed(() => qaCreateBlockers(form))

const qaLocalizationFields = computed(() => [
  { key: 'title', get label() { return t('cms.question') }, source: record.value?.question },
  { key: 'summary', get label() { return t('cms.answer') }, source: record.value?.answer, multiline: true, rows: 4 },
])
const organizationLocalizationSettingsPath = computed(() => `/dashboard/${route.params.org_slug}/website/preferences/localization`)

const navigationGroups = computed<EditorNavigationGroup[]>(() => [
  {
    id: 'question',
    items: [
      { id: 'question', get label() { return t('cms.question') }, get summary() { return form.question.trim() || t('cms.not_written_yet') }, to: sectionUrl('question') },
      { id: 'answer', get label() { return t('cms.answer') }, get summary() { return form.answer.trim() || t('cms.no_answer_yet_405cf3') }, to: sectionUrl('answer') },
      { id: 'visibility', get label() { return t('cms.status') }, get summary() { return form.published ? t('cms.published') : t('cms.draft') }, to: sectionUrl('visibility') },
    ],
  },
])

const { title: newTitle, firstStep, saveLabel, saveDisabled, save: saveOpenSection } = useCreateWalk({
  recordPath,
  isNew,
  openKey,
  labels: SECTION_LABELS,
  order: ['question'],
  missing: key => blockers.value.some(section => section === key),
  noun: 'question',
  saving,
  existingBlocked: () => !record.value || Boolean(blockers.value.length)
    || (form.question === record.value.question && form.answer === (record.value.answer ?? '') && form.published === (record.value.status === 'published')),
  commit,
})

function rememberRecord(saved: QaRow) {
  const key = indexKey(saved.page_path)
  const held = realtime.held.get(key)
  if (isQaResponse(held)) {
    const qa = [...held.qa.filter(row => row.id !== saved.id), saved].sort((a, b) => a.sort_order - b.sort_order)
    realtime.held.hold(realtime.held.begin(key, businessChanged), { ...held, qa }, Date.now() + 30_000, 16)
  }
  const detail = `website:${qaRecordKey(organizationId, locationScope.value, saved.id)}`
  realtime.held.hold(realtime.held.begin(detail, businessChanged), { qa: [saved] }, Date.now() + 30_000, 16)
}

async function commit() {
  // The PATCH sends the whole record, and the form holds the row it was loaded
  // from. With no row — a load that failed — it holds its own blank defaults,
  // and saving would write those over the stored question.
  if (!isNew.value && !record.value) {
    errorMessage.value = t('cms.this_question_could_not_be_loaded_so_it_cannot_be_saved')
    return
  }
  saving.value = true
  errorMessage.value = ''
  try {
    const pagePath = route.query.page_path
    if (!locationScope.value && isNew.value && pagePath !== undefined && (typeof pagePath !== 'string' || !pagePath.trim() || !pagePath.startsWith('/') || pagePath.startsWith('//'))) {
      throw new Error(t('cms.choose_one_page_for_this_question_before_creating_it'))
    }
    const body = {
      // A site question is filed under the page the list was showing, and an
      // existing one keeps the page it already carries.
      ...(locationScope.value
        ? {}
        : { page_path: isNew.value ? pagePath ?? null : record.value?.page_path ?? null }),
      question: form.question.trim(),
      answer: form.answer.trim() || null,
      status: form.published ? 'published' : 'hidden',
    }
    if (isNew.value) {
      const created = await dashboardApi(qaEndpoint.value, { method: 'POST', body, validate: isQaCreated })
      rememberRecord(created)
      Object.assign(form, emptyDraft())
      // The record it became, not the `new` form it was, so Back from a saved
      // question goes to the list and never to an empty Add screen.
      await navigateTo({ path: `${qaPath.value}/${created.id}`, query: route.query }, { replace: true })
      return
    }
    const { qa } = await dashboardApi(`${qaEndpoint.value}/${qaId.value}`, { method: 'PATCH', body, validate: isQaUpdated })
    rememberRecord(qa)
    data.value = { qa: [qa] }
    await level.close()
  } catch (error) {
    errorMessage.value = getErrorMessage(error, t('cms.failed_to_save_question'))
  } finally {
    saving.value = false
  }
}

/** A cancelled leaf puts the loaded question back before it closes. */
function revert() {
  if (record.value) loadForm(record.value)
}

provide(qaEditorKey, { form, saving, saveDisabled, saveLabel, errorMessage, revert, save: saveOpenSection })

useSeoMeta({ title: () => t('cms.question_blawby_dashboard'), robots: 'noindex, nofollow' })
</script>
