<template>
  <DashboardLeafPanel v-if="isNew" id="new-automatic-message" :title="createLabels.title" :lead="$t('cms.a_message_sent_on_its_own_to_every_value_1_you_choose', { value_1: counterparty })" :saving="saving" :disabled="disabled" :save-label="saveLabel" :error="error" @cancel="revert" @save="commit">
    <UButton v-if="recoveryLabel" :label="recoveryLabel" color="neutral" variant="outline" class="mb-6" :disabled="saving" @click="recover" />
    <UForm :state="draft" :disabled="saving" @submit="commit"><AutomaticMessageFields /></UForm>
  </DashboardLeafPanel>
  <DashboardIndexPanel v-else id="automatic-message" :title="saved?.title ?? $t('cms.automatic_message')" :auto-open="`${level.path.value}/content`">
    <template v-if="saved && manage" #right><UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="$t('cms.delete_automatic_message')" :disabled="saving" @click="deleteOpen = true" /></template>
    <UAlert v-if="loadError" color="error" :title="$t('cms.automatic_message_could_not_be_loaded')" :description="loadError" />
    <EditorNavigationList v-else :groups="groups" :active-item="level.child.value" />
  </DashboardIndexPanel>
  <UModal v-model:open="deleteOpen" :title="$t('cms.delete_automatic_message')" :description="$t('cms.its_pending_messages_are_cancelled_messages_already_sent_stay_in_each_conversation')" :dismissible="!saving">
    <template #body><UAlert v-if="actionError" color="error" :description="actionError" /></template>
    <template #footer><UButton :label="$t('cms.cancel')" color="neutral" variant="link" :disabled="saving" @click="deleteOpen = false" /><UButton :label="$t('cms.delete_automatic_message')" color="error" :loading="saving" @click="remove" /></template>
  </UModal>
</template>
<script lang="ts">
import type { InjectionKey, Ref, ComputedRef } from 'vue'
import type { MessageTemplate, GuestMessageSchedule, MessageOfferingOptions } from '~/lib/components/workspace/messages/guest-messaging-client'
export interface AutomaticMessageEditor {
  draft: Ref<{ title: string; body: string; schedule: GuestMessageSchedule }>
  options: ComputedRef<MessageOfferingOptions | null>
  offeringsError: ComputedRef<string>
  vertical: ComputedRef<string>
  manage: ComputedRef<boolean>
  saving: Ref<boolean>
  error: ComputedRef<string>
  disabled: ComputedRef<boolean>
  saveLabel: ComputedRef<string | undefined>
  save: () => Promise<void>
  revert: () => void
  recoveryLabel: ComputedRef<string | null>
  recover: () => Promise<void>
}
export const automaticMessageEditorKey = Symbol('automatic-message-editor') as InjectionKey<AutomaticMessageEditor>
</script>
<script setup lang="ts">


import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import AutomaticMessageFields from '~/components/dashboard/AutomaticMessageFields.vue'
import { isNavigationFailure } from 'vue-router'
import { isMessageOfferings, isMessageTemplateResponse, isMessageTemplatePage, messageScheduleLabel } from '~/lib/components/workspace/messages/guest-messaging-client'
import { isRecord } from '~/utils/api-clients'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
import { getErrorMessage, isNotFoundError } from '~/utils/errors'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


const route = useRoute()
const level = useRouteLevel()
const dashboard = useDashboardOrganization()
const api = useDashboardApi()
const templateId = computed(() => String(route.params.template_id))
const isNew = computed(() => templateId.value === 'new')
const createLabels = newRecordLabels('automatic message')
const key = `automatic-message:${dashboard.organizationId.value}:${templateId.value}`
const { data, error: readError, refresh } = await useAsyncData(key, () => isNew.value ? Promise.resolve(null) : api(`/api/dashboard/message-templates/${encodeURIComponent(templateId.value)}`, { validate: isMessageTemplateResponse }))
watchEffect(() => { if (isNotFoundError(readError.value)) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.automatic_message_not_found') } })) })
const saved = computed(() => data.value?.template ?? null)
const empty = () => ({ title: '', body: '', schedule: { trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: [] } as GuestMessageSchedule })
const draft = useState(`${key}:draft`, empty)
const creation = useState(`${key}:creation`, () => ({ id: null as string | null, uncertain: false }))
const clone = (reply: MessageTemplate) => ({ title: reply.title, body: reply.body, schedule: JSON.parse(JSON.stringify(reply.schedule)) as GuestMessageSchedule })
watch(saved, reply => { if (reply) draft.value = clone(reply) }, { immediate: true })
const saving = ref(false)
const actionError = ref('')
const deleteOpen = ref(false)
const loadError = computed(() => readError.value ? getErrorMessage(readError.value, t('cms.the_automatic_message_could_not_be_loaded')) : '')
const error = computed(() => loadError.value || actionError.value)
const { data: offeringsData, error: offeringsReadError } = await useAsyncData(`automatic-message-offerings:${dashboard.organizationId.value}`, () => api('/api/dashboard/message-templates/offerings', { validate: isMessageOfferings }))
const options = computed(() => offeringsData.value ?? null)
const manage = computed(() => options.value?.can_manage === true)
const offeringsError = computed(() => offeringsReadError.value ? getErrorMessage(offeringsReadError.value, t('cms.booking_choices_could_not_be_loaded')) : '')
const vertical = computed(() => dashboard.organization.value?.vertical ?? '')
const counterparty = computed(() => vertical.value === 'service' ? resolveBookingPresentation('service', 'service', presentationLocale.value).counterpartyNoun : 'guest')
watchEffect(() => { if (level.child.value && (isNew.value || !['content', 'schedule'].includes(level.child.value))) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.automatic_message_concern_not_found') } })) })
const valid = computed(() => {
  if (!draft.value.title.trim() || !draft.value.body.trim()) return false
  const schedule = draft.value.schedule
  const editor = options.value
  return (editor && !offeringsError.value && schedule.product_ids.length > 0 && schedule.product_ids.length <= editor.max_offerings
    && schedule.product_ids.every(id => editor.offerings.some(offering => offering.id === id))
    && (schedule.trigger === 'booking_received' || ('offset_hours' in schedule ? editor.offset_hours.some(offset => offset.value === schedule.offset_hours)
      : editor.offset_days.some(offset => offset.value === schedule.offset_days) && /^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.local_time)))) === true
})
const dirty = computed(() => !saved.value || JSON.stringify(draft.value) !== JSON.stringify(clone(saved.value)))
const saveLabel = computed(() => isNew.value ? createLabels.action : undefined)
const disabled = computed(() => saving.value || !manage.value || Boolean(loadError.value) || !valid.value || !dirty.value || isNew.value && Boolean(creation.value.id || creation.value.uncertain))
const recoveryLabel = computed(() => !isNew.value ? null : creation.value.id ? t('cms.open_created_automatic_message') : creation.value.uncertain ? t('cms.review_automatic_messages_before_creating_another') : null)
const groups = computed<EditorNavigationGroup[]>(() => [{ id: 'automatic-message', items: [
  { id: 'content', get label() { return t('cms.message') }, get summary() { return draft.value.body || t('cms.write_the_message') }, to: `${level.path.value}/content` },
  { id: 'schedule', get label() { return t('cms.when_it_is_sent') }, summary: messageScheduleLabel(draft.value.schedule, vertical.value), to: `${level.path.value}/schedule` },
] }])

function revert() { draft.value = saved.value ? clone(saved.value) : empty(); actionError.value = '' }
async function commit() {
  if (saving.value || disabled.value) return
  saving.value = true
  actionError.value = ''
  try {
    if (isNew.value) creation.value.uncertain = true
    const result = await api(isNew.value ? '/api/dashboard/message-templates' : `/api/dashboard/message-templates/${encodeURIComponent(templateId.value)}`, {
      method: isNew.value ? 'POST' : 'PUT', body: { ...draft.value, ...(saved.value ? { version: saved.value.version } : {}) }, validate: isMessageTemplateResponse,
    })
    if (isNew.value) creation.value = { id: result.template.id, uncertain: false }
    await refreshNuxtData([`automatic-messages:${dashboard.organizationId.value}`, `reply-picker:${dashboard.organizationId.value}`])
    if (isNew.value) {
      await recover()
    } else {
      await refresh()
      if (readError.value) throw readError.value
      await navigateTo(level.path.value)
    }
  } catch (cause) { actionError.value = `${getErrorMessage(cause, t('cms.the_automatic_message_could_not_be_saved'))}${isNew.value ? creation.value.id ? t('cms.the_reply_was_created_open_it_to_continue') : t('cms.its_creation_could_not_be_confirmed_review_automatic_messages_before_creating_another') : ''}` }
  finally { saving.value = false }
}
async function recover() {
  actionError.value = ''
  try {
    if (creation.value.id) {
      await api(`/api/dashboard/message-templates/${encodeURIComponent(creation.value.id)}`, { validate: isMessageTemplateResponse })
      const navigation = await navigateTo(`${level.path.value.replace(/\/new$/, '')}/${encodeURIComponent(creation.value.id)}`)
      if (isNavigationFailure(navigation)) throw navigation
    } else {
      await api('/api/dashboard/message-templates', { query: { limit: 50, offset: 0 }, validate: isMessageTemplatePage })
      await refreshNuxtData(`automatic-messages:${dashboard.organizationId.value}`)
      const navigation = await navigateTo(level.to.value!)
      if (isNavigationFailure(navigation)) throw navigation
    }
    clearNuxtState(`${key}:draft`, { reset: true })
    clearNuxtState(`${key}:creation`, { reset: true })
  } catch (cause) { actionError.value = getErrorMessage(cause, t('cms.automatic_messages_could_not_be_reviewed_do_not_create_the_reply_again')) }
}
async function remove() {
  if (!saved.value || saving.value || !manage.value) return
  saving.value = true
  actionError.value = ''
  try {
    await api(`/api/dashboard/message-templates/${encodeURIComponent(saved.value.id)}`, { method: 'DELETE', body: { version: saved.value.version }, validate: (value): value is { status: 'deleted' } => isRecord(value) && value.status === 'deleted' })
    await refreshNuxtData([`automatic-messages:${dashboard.organizationId.value}`, `reply-picker:${dashboard.organizationId.value}`])
    clearNuxtState(`${key}:draft`, { reset: true })
    await navigateTo(level.to.value!)
  } catch (cause) { actionError.value = getErrorMessage(cause, t('cms.the_automatic_message_could_not_be_deleted')) }
  finally { saving.value = false }
}
provide(automaticMessageEditorKey, { draft, options, offeringsError, vertical, manage, saving, error, disabled, saveLabel, save: commit, revert, recoveryLabel, recover })
</script>
