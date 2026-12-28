<template>
  <div class="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
    <!-- A request that failed, or a conversation that is gone, is a state this surface shows rather than a blank column. -->
    <div v-if="!thread && !pending" class="pt-3" :class="dashboardGutterClass">
      <UAlert
        color="error"
        variant="soft"
        :title="isNotFoundError(error) ? $t('cms.this_conversation_is_no_longer_available') : $t('cms.conversation_could_not_be_loaded')"
        :description="isNotFoundError(error) ? $t('cms.it_may_have_been_deleted_or_the_link_is_from_another_business') : getErrorMessage(error, $t('cms.conversation_request_failed'))"
      />
    </div>

    <template v-else-if="thread">
      <DefineTeamDeliveryFailure v-slot="{ failures, showReason }: { failures: ConversationDelivery[]; showReason?: boolean }">
        <div v-if="failures.length" class="mt-1 text-xs text-error" data-team-delivery-failure>
          <p>{{ $t('cms.message_saved_value_1', { value_1: failures.length === 1 ? $t('cms.a_notification_failed') : $t('cms.value_1_notifications_failed', { value_1: failures.length }) }) }}</p>
          <UCollapsible v-if="!showReason || failures.some(delivery => delivery.error)">
            <UButton color="error" variant="link" size="xs" class="p-0" :label="$t('cms.delivery_error_details')" trailing-icon="i-lucide-chevron-down" />
            <template #content>
              <p v-for="delivery in showReason ? failures.filter(delivery => delivery.error) : failures" :key="delivery.id" class="mt-1 whitespace-pre-wrap break-words">
                {{ showReason ? `${delivery.channel}: ${delivery.error}` : $t(`cms.${delivery.channel}`) }}
              </p>
            </template>
          </UCollapsible>
        </div>
      </DefineTeamDeliveryFailure>
      <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-default" style="overflow-anchor: none">
        <div v-if="before || olderError" class="flex flex-col items-center gap-2 pt-3">
          <UButton v-if="before" color="neutral" variant="ghost" :loading="loadingOlder" @click="loadOlder">{{ $t('cms.earlier_messages') }}</UButton>
          <p v-if="olderError" class="text-sm text-error" role="alert">{{ olderError }}</p>
        </div>
        <div class="flex flex-col gap-1 py-4" :class="dashboardGutterClass">
          <p v-if="!rows.length && !pending && !error" class="py-10 text-center text-muted">{{ $t('cms.start_the_conversation') }}</p>
          <template v-for="item in rows" :key="item.key">
            <p v-if="item.type === 'day'" class="mb-1 mt-3 text-center text-xs font-medium text-dimmed">{{ item.label }}</p>

            <p v-else-if="item.type === 'event'" class="my-2 text-center text-xs text-muted">
              {{ item.text }}<template v-if="item.agreement"> · <button type="button" class="font-medium text-highlighted underline underline-offset-4" data-testid="conversation-open-agreement" @click="agreementOpen = true">{{ $t('cms.view') }}</button></template>
            </p>

            <p v-else-if="item.type === 'reservation'" class="my-2 text-center text-xs text-muted">
              {{ item.text ? `${item.text} ` : '' }}<NuxtLink :to="item.to" class="font-medium text-highlighted underline underline-offset-4" prefetch prefetch-on="interaction" data-testid="conversation-show-reservation" :title="reservationRead.error.value?.message" @pointerenter="prefetchReservation(item.to)" @focus="prefetchReservation(item.to)">{{ $t('cms.show_reservation') }}</NuxtLink>
            </p>

            <!-- What Blawby says in a team conversation sits in the middle, as Airbnb's own lines and cards do: a job is a card with its Done, a reminder is a line. -->
            <div v-else-if="thread.kind === 'team' && item.runs.every(message => message.automatic)" class="my-2 flex w-full flex-col items-center gap-2" :data-message="item.key">
              <template v-for="message in item.runs" :key="message.id">
                <div v-if="message.job" class="w-full max-w-md rounded-[28px] bg-accented/50 p-2" :data-team-message="message.id" data-automatic data-testid="conversation-job-card">
                  <div class="rounded-3xl bg-default p-4 shadow-sm">
                    <div class="flex items-center justify-between gap-2">
                      <p class="text-sm text-muted">{{ $t('cms.job') }}</p>
                      <UBadge v-if="message.job_status === 'done'" :label="$t('cms.done')" color="success" variant="subtle" size="sm" />
                      <UBadge v-else-if="message.job_status === 'cancelled'" :label="$t('cms.cancelled')" color="neutral" variant="subtle" size="sm" />
                      <UBadge v-else-if="message.job_status === 'skipped'" :label="$t('cms.skipped')" color="neutral" variant="subtle" size="sm" />
                      <UBadge v-else-if="message.job_confirmation === 'confirmed'" :label="$t('cms.confirmed')" color="success" variant="subtle" size="sm" />
                      <UBadge v-else-if="message.job_confirmation === 'not_confirmed'" :label="$t('cms.not_confirmed_yet')" color="warning" variant="subtle" size="sm" />
                    </div>
                    <p class="mt-0.5 whitespace-pre-wrap break-words text-base font-semibold text-highlighted">{{ message.body }}</p>
                    <div v-if="message.photos.length" class="mt-3 grid gap-1" :class="message.photos.length > 1 ? 'grid-cols-2' : 'grid-cols-1'">
                      <button v-for="(photo, at) in message.photos" :key="photo.id" type="button" class="block overflow-hidden rounded-2xl bg-accented" :aria-label="$t('cms.open_photo_value_1_of_value_2', { value_1: at + 1, value_2: message.photos.length })" @click="viewer = { photos: message.photos.map(item => ({ url: item.url })), at }">
                        <img :src="photo.thumbnail_url" alt="" loading="lazy" class="size-full object-cover" :class="message.photos.length > 1 ? 'aspect-square' : 'max-h-64'">
                      </button>
                    </div>
                    <!-- A clean given to you: accept it, or hand it to the home's next cleaner. -->
                    <div v-if="data?.job_responses?.[message.id]" class="mt-3 grid grid-cols-2 gap-2">
                      <UButton :label="$t('cms.accept')" color="neutral" block class="rounded-xl" :loading="closing" data-testid="conversation-job-accept" @click="emit('accept', message.id)" />
                      <UButton :label="$t('cms.can_t_do_it')" color="neutral" variant="outline" block class="rounded-xl" :disabled="closing" data-testid="conversation-job-decline" @click="emit('decline', message.id)" />
                    </div>
                    <UButton v-if="data?.job_actions?.[message.id] && !data.job_responses?.[message.id]" :label="$t(data.job_checklists?.includes(message.id) ? 'cms.open_checklist' : 'cms.done')" color="neutral" variant="soft" block class="mt-3 rounded-xl" :loading="closing" data-testid="conversation-job-done" @click="emit('done', message.id)" />
                    <TeamDeliveryFailure v-if="!personalScope && thread.organization_id === organizationId" :failures="failedDeliveries(message)" />
                  </div>
                </div>
                <p v-else class="max-w-md whitespace-pre-wrap text-center text-sm text-muted" :data-team-message="message.id" data-automatic>{{ message.body }}</p>
              </template>
            </div>

            <div v-else class="flex min-w-0 max-w-[76%] flex-col gap-0.5" :class="item.mine ? 'items-end self-end' : 'relative items-start self-start pl-10'" :data-message="item.key">
              <span v-if="!item.mine" class="absolute bottom-0 left-0"><InboxAvatar :name="item.runs[0]!.author" :initial="initialOf(item.runs[0]!.author)" :image="imageOf(item.runs[0]!.author_user_id)" :support="thread.kind === 'support'" size="sm" /></span>
              <!-- Airbnb's run header: "Shoba · Host 9:52 AM". -->
              <p class="mb-1 mt-3 text-xs text-muted"><span class="font-semibold text-highlighted">{{ [item.runs[0]!.author, item.runs[0]!.side === 'business' ? titleOf(item.runs[0]!.author_user_id) : null].filter(Boolean).join(' · ') }}</span> {{ item.runs[0]!.time }}</p>
              <div v-for="message in item.runs" :key="settledKeys[message.id] ?? message.id" class="group/message flex min-w-0 flex-col" :class="item.mine ? 'items-end' : 'items-start'" :data-team-message="thread.kind === 'team' ? message.id : undefined" :data-automatic="message.automatic || undefined">
                <!-- A turnover checklist submitted with Done: one card, its photos beside their references. -->
                <div v-if="message.checklist" class="flex w-full min-w-0 items-start gap-2" :class="item.mine ? 'flex-row-reverse' : ''">
                  <TurnoverChecklistCard :checklist="message.checklist" :sent-at="message.sent_at" :assignee="assigneeName(message.assigned_user_id)" @message="draftToAssignee" @view="(photos, at) => viewer = { photos: photos.map(photo => ({ url: photo.url })), at }" />
                  <UDropdownMenu v-if="messageActions(message, item.mine).length" :items="messageActions(message, item.mine)" :content="{ align: item.mine ? 'end' : 'start' }">
                    <UButton icon="i-lucide-ellipsis" color="neutral" variant="outline" square size="sm" class="shrink-0 rounded-full" :aria-label="$t('cms.actions_for_value_1_s_message', { value_1: message.author })" />
                  </UDropdownMenu>
                </div>
                <div v-else-if="message.photos.length" class="grid max-w-sm gap-1" :class="[message.photos.length > 1 ? 'grid-cols-2' : 'grid-cols-1', message.sending ? 'opacity-60' : '']">
                  <button
                    v-for="(photo, at) in message.photos"
                    :key="photo.id"
                    type="button"
                    class="block overflow-hidden rounded-2xl bg-accented focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverted"
                    :aria-label="$t('cms.open_photo_value_1_of_value_2_from_value_3', { value_1: at + 1, value_2: message.photos.length, value_3: message.author })"
                    @click="viewer = { photos: message.photos.map(item => ({ url: item.url })), at }"
                  >
                    <img :src="photo.thumbnail_url" alt="" :width="photo.width ?? undefined" :height="photo.height ?? undefined" loading="lazy" class="size-full object-cover" :class="message.photos.length > 1 ? 'aspect-square' : 'max-h-80'">
                  </button>
                </div>
                <div v-if="message.body && !message.checklist" class="flex min-w-0 max-w-full items-center gap-2" :class="item.mine ? 'flex-row-reverse' : ''">
                  <div
                    class="min-w-0 whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-base [overflow-wrap:anywhere]"
                    :class="[item.mine ? 'bg-inverted text-inverted' : 'bg-accented/70 text-highlighted', message.sending ? 'opacity-60' : '']"
                  ><template v-for="(part, index) in linkParts(message.body)" :key="index"><a v-if="part.link" :href="part.text" target="_blank" rel="noopener noreferrer" class="underline">{{ part.text }}</a><template v-else>{{ part.text }}</template></template></div>
                  <!-- What can be done with one message sits behind ⋯ beside it, as on Airbnb, not under every bubble. -->
                  <UDropdownMenu v-if="messageActions(message, item.mine).length" :items="messageActions(message, item.mine)" :content="{ align: item.mine ? 'end' : 'start' }">
                    <UButton icon="i-lucide-ellipsis" color="neutral" variant="outline" square size="sm" class="shrink-0 rounded-full opacity-0 transition group-hover/message:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100" :aria-label="$t('cms.actions_for_value_1_s_message', { value_1: message.author })" />
                  </UDropdownMenu>
                </div>
                <a
                  v-for="file in message.files"
                  :key="file.id"
                  :href="file.url"
                  target="_blank"
                  rel="noopener"
                  data-testid="conversation-file"
                  class="flex max-w-sm items-center gap-2.5 rounded-2xl border border-default px-3.5 py-2.5 text-sm hover:bg-elevated"
                >
                  <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-muted" />
                  <span class="min-w-0 truncate font-medium text-highlighted">{{ file.name }}</span>
                  <span v-if="file.size !== null" class="shrink-0 text-xs text-muted">{{ file.size < 1048576 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1048576).toFixed(1)} MB` }}</span>
                </a>
                <p v-if="message.unshown_files" class="mx-1 mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                  <UIcon name="i-lucide-paperclip" class="size-3.5 shrink-0" />{{ message.unshown_files === 1 ? $t('cms.sent_a_file_that_can_t_be_shown_here') : $t('cms.sent_value_1_files_that_can_t_be_shown_here', { value_1: message.unshown_files }) }}
                </p>
                <p v-if="message.receipt && (conversationDeliveryFailed(message.deliveries) || message.id === newestBusinessId)" class="mt-0.5 text-xs" :class="conversationDeliveryFailed(message.deliveries) ? 'text-error' : 'text-muted'">
                  {{ message.receipt }}<template v-if="message.retryable"> · <button type="button" class="underline underline-offset-2 disabled:opacity-50" :disabled="retrying" @click="retry(message.id)">{{ $t('cms.try_again') }}</button></template>
                </p>
                <TeamDeliveryFailure v-if="thread.kind === 'team'" :failures="failedDeliveries(message)" :show-reason="true" />
              </div>
            </div>
          </template>
        </div>
      </div>

      <div class="shrink-0 pb-6 pt-2" :class="dashboardGutterClass">
        <UAlert v-if="actionError || readError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="actionError ?? readError ?? undefined" class="mb-2" />
        <UButton v-if="readError" class="mb-2" color="neutral" variant="ghost" @click="readThroughNewest">{{ $t('cms.retry_read_receipt') }}</UButton>

        <!-- Suggested replies: rows above the composer, never side by side; one fills the field and does not send. -->
        <div v-if="suggestions.length" class="mb-2">
          <div class="mb-2 flex items-center gap-2 text-sm font-semibold text-highlighted">
            <i18n-t keypath="cms.content_1_suggested_replies" scope="global"><template #content_1><UIcon name="i-lucide-sparkles" class="size-[18px]" /></template></i18n-t> <button type="button" class="ms-auto flex size-6 items-center justify-center" :aria-label="$t('cms.dismiss_suggested_replies')" @click="suggestions = []">
              <UIcon name="i-lucide-x" class="size-4" />
            </button>
          </div>
          <div class="flex flex-col gap-2">
            <button v-for="(option, index) in suggestions" :key="option" type="button" class="flex min-h-12 items-center gap-3 rounded-2xl bg-elevated px-4 py-3 text-left text-base text-highlighted transition hover:bg-accented" @click="useSuggestion(option, index)">
              <span class="flex-1">{{ option }}</span>
              <UIcon name="i-lucide-arrow-up-right" class="size-4 shrink-0 text-muted" />
            </button>
          </div>
        </div>
        <p v-if="suggestionError" class="mb-2 flex items-center gap-2 text-xs text-muted">
          {{ suggestionError }}
          <UButton :label="$t('cms.retry')" color="neutral" variant="link" size="xs" @click="generateSuggestions" />
        </p>

        <UAlert v-if="requestingChange" class="mb-3" color="info" variant="soft" :description="t(changeRequestSent ? 'booking.change_request_sent' : 'booking.change_request_help')" />
        <MessageComposer ref="composer" v-model="draft" v-model:photos="chosen" v-model:send-at="sendAt" :sending="sending" :channel="thread.composer.channel" :send-later="!personalScope && thread.kind !== 'team'" :suggest-reply="suggestionsOn && !!latestGuestMessage && !personalScope" :generating-suggestions="generatingSuggestions" :placeholder="thread.kind === 'team' ? $t('cms.message_your_team') : undefined" :send-label="requestingChange && !changeRequestSent ? t('booking.request_change') : guestThread ? t('cms.send_reply') : t('cms.default_send_message')" @send="sendReply" @suggest-reply="generateSuggestions" />
        <MessagePhotoViewer v-model="viewer" />
        <DashboardCreateForm v-if="repairing" :document="repairing" form-id="task-create-form" data-testid="task-create"
          @dismiss="dismissRepair" @saved="taskCreated" />
        <!-- The booking's agreement, opened from its record in the thread: how a guest invited to the conversation reads and signs it. -->
        <DashboardListItemDialog v-if="agreementOpen" v-model:open="agreementOpen" :title="$t('cms.agreement')" :show-actions="false">
          <BookingAgreement
            :conversation-id="threadId"
            @open-signing="(agr) => {
              agreementOpen = false
              signingAgreement = agr
              signingOpen = true
            }"
          />
        </DashboardListItemDialog>
        <AgreementSignSheet
          v-if="signingAgreement"
          v-model:open="signingOpen"
          :conversation-id="threadId"
          :agreement="signingAgreement"
          @signed="refresh()"
        />
        <ReportDialog :open="reporting !== null" :title="$t('cms.report_this_message')" :description="reporting ? $t('cms.tell_blawby_what_is_wrong_with_value_1_s_message', { value_1: reporting.author }) : ''" confirm-label="Report" :saving="reportSaving" :error="reportError" @submit="report" @close="reporting = null" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { conversationDeliveryFailed } from '~/shared/messages-contract'
import { isConversationEntriesPage, isConversationEntry, isConversationOperation } from './guest-thread-client'

// A web link in a message opens: text is split around https:// addresses and rendered as text, never as HTML.
function linkParts(text: string): Array<{ text: string; link: boolean }> {
  return text.split(/(https:\/\/[^\s]+)/u).filter(Boolean).map(part => ({ text: part, link: part.startsWith('https://') }))
}
import BookingAgreement from '~/components/booking/BookingAgreement.vue'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import type { ConversationDelivery, ConversationEntriesPage, ConversationEntry, ConversationPage } from '~/shared/messages-contract'
import type { MessageIdentity } from '~/shared/dashboard-invalidations'

import { createReusableTemplate, useDocumentVisibility } from '@vueuse/core'
import { getErrorMessage, isNotFoundError } from '~/utils/errors'
import { useDashboardInvalidations } from '~/composables/useDashboardInvalidations'
import { authClient } from '~/lib/auth-client'
import MessageComposer, { messageReplyForm, sameMessagePhotos, useMessagePhotoDraft, type MessagePhotoDraft } from './MessageComposer.vue'
import MessagePhotoViewer, { type MessagePhotoViewerState } from './MessagePhotoViewer.vue'
import InboxAvatar from './InboxAvatar.vue'
import TurnoverChecklistCard from './TurnoverChecklistCard.vue'
import ReportDialog from './ReportDialog.vue'
import DashboardCreateForm from '~/components/dashboard/DashboardCreateForm.vue'
import type { DashboardDocumentReference } from '~/shared/dashboard-presentation'
import AgreementSignSheet from '~/components/booking/AgreementSignSheet.vue'
import type { BookingAgreement as BookingAgreementRecord } from '~/shared/agreements'
import { isScheduledMessageResponse, isSuggestedReplies, useSuggestedReplies } from './guest-messaging-client'
import { dashboardGutterClass } from '~/lib/components/workspace/dashboard/dashboardPanelContext'

const props = withDefaults(defineProps<{ threadId: string; personalScope?: boolean; history: ReturnType<typeof useConversation>; reservationTo?: string | null; closing?: boolean }>(), { personalScope: false, closing: false })
const agreementOpen = ref(false)
const signingAgreement = ref<BookingAgreementRecord | null>(null)
const signingOpen = ref(false)
const reservationRead = useDashboardReservationPrefetch()
const router = useRouter()
function prefetchReservation(to: string) {
  if (props.personalScope) return
  const id = router.resolve(to).params.record_id
  if (typeof id === 'string') reservationRead.prefetch(id)
}
const emit = defineEmits<{ done: [messageId: string]; accept: [messageId: string]; decline: [messageId: string] }>()

const dashboard = useDashboardOrganization()
const route = useRoute()
const dashboardApi = useDashboardApi()
const toast = useToast()
const { locale, t } = useI18n()
const session = authClient.useSession()
const userId = computed(() => session.value.data?.user.id)
const { readPage, path, organizationId } = props.history
const { data, pending, error, refresh: refreshHead, clear } = props.history.request
const thread = computed(() => data.value?.conversation ?? null)
const conversationOrganization = computed(() => thread.value?.organization_id ?? organizationId.value ?? undefined)
const realtime = useDashboardInvalidations()
const guestThread = computed(() => thread.value?.kind === 'team' ? null : thread.value)
const entries = computed(() => data.value?.entries ?? [])
const clockFormat = computed(() => new Intl.DateTimeFormat(locale.value, { hour: 'numeric', minute: '2-digit' }))
const older = shallowRef<ConversationEntriesPage[]>([])
const olderError = ref<string | null>(null)
const loadingOlder = ref(false)
const transcriptPage = computed(() => data.value?.page)
const before = computed(() => older.value.length ? older.value[0]!.page.before : transcriptPage.value?.before)
let olderRequest: AbortController | undefined

function clearTranscript() {
  realtime.held.take(`conversation:${props.threadId}:${locale.value}`)
  olderRequest?.abort()
  older.value = []
  clear()
}

async function loadOlder() {
  if (!before.value || loadingOlder.value || pending.value || reconciling) return
  const cursor = before.value
  const controller = new AbortController()
  olderRequest = controller
  loadingOlder.value = true
  olderError.value = null
  try {
    const previous = await readPage(cursor, controller.signal)
    if (controller.signal.aborted || cursor !== before.value || previous.conversation_id !== props.threadId) return
    const el = scroller.value
    const height = el?.scrollHeight ?? 0
    const top = el?.scrollTop ?? 0
    older.value = [previous, ...older.value]
    await nextTick()
    if (el) el.scrollTop = top + el.scrollHeight - height
  } catch (cause) {
    if (!controller.signal.aborted) {
      olderError.value = getErrorMessage(cause, t('cms.older_messages_could_not_be_loaded'))
      if (isNotFoundError(cause) || (isRecord(cause) && (cause.statusCode === 401 || cause.statusCode === 403))) clearTranscript()
    }
  } finally {
    loadingOlder.value = false
  }
}

async function refresh(rebuild = true) {
  olderRequest?.abort()
  const previous = data.value ?? null
  const revision = accessRevision
  await refreshHead()
  if (revision !== accessRevision) return
  if (!rebuild && retainOlder(previous)) return
  await reconcileOlder(previous?.page, older.value.length)
}

// A create can shift rows out of the head without changing the older window.
function retainOlder(previous: ConversationPage | null): boolean {
  if (!previous || !older.value.length) return true
  const current = data.value
  if (!current) return false
  if (previous.page.oldest === current.page.oldest) return true
  const headIds = new Set(current.entries.filter(item => item.type !== 'day').map(item => item.id))
  const overlap = previous.entries.findIndex(item => headIds.has(item.id))
  if (overlap < 0) return false
  const pages = older.value
  const last = pages.at(-1)!
  older.value = [...pages.slice(0, -1), { ...last, entries: [...last.entries, ...previous.entries.slice(0, overlap)] }]
  return true
}

async function reconcileOlder(previousHead: typeof transcriptPage.value | undefined, olderPages: number) {
  if (!thread.value) { older.value = []; return }
  // Rebuild the loaded cursor window when the head moves or an existing
  // message changes. Commit the older pages together so deleted rows vanish.
  const nextHead = transcriptPage.value
  if (olderPages && nextHead) {
    const controller = new AbortController()
    olderRequest = controller
    const pages: ConversationEntriesPage[] = []
    let cursor = nextHead.before
    const oldest = older.value[0]?.page.oldest ?? previousHead?.oldest
    try {
      for (let remaining = olderPages + 1; cursor && remaining > 0; remaining--) {
        const page = await readPage(cursor, controller.signal)
        pages.unshift(page)
        cursor = page.page.before
        if (oldest !== null && oldest !== undefined && page.page.oldest !== null && page.page.oldest <= oldest) break
      }
      if (!controller.signal.aborted) older.value = pages
    } catch (cause) {
      if (!controller.signal.aborted) {
        olderError.value = getErrorMessage(cause, t('cms.loaded_messages_could_not_be_refreshed'))
        if (isNotFoundError(cause) || (isRecord(cause) && (cause.statusCode === 401 || cause.statusCode === 403))) clearTranscript()
      }
    }
  }
}
onScopeDispose(() => olderRequest?.abort())
const guestActions = computed(() => `/api/dashboard/organizations/${organizationId.value}/guest-threads/${encodeURIComponent(props.threadId)}`)

const draft = ref('')
const composer = useTemplateRef('composer')
function assigneeName(id?: string) {
  if (!id || id === userId.value) return undefined
  return thread.value?.participants.find(person => person.id === id)?.name.trim().split(/\s+/)[0]
}
function draftToAssignee(name: string) {
  if (!draft.value.trim()) draft.value = t('cms.checklist_message_greeting', { name })
  composer.value?.focus()
}
// A suggestion on Today opens the conversation with its message written in the navigation's state; the owner reviews and sends it.
watch(() => props.threadId, () => {
  if (!import.meta.client || props.personalScope) return
  const { draft: written, ...state } = (window.history.state ?? {}) as Record<string, unknown>
  if (typeof written !== 'string') return
  if (!draft.value.trim()) draft.value = written
  window.history.replaceState(state, '')
}, { immediate: true })
const requestingChange = computed(() => props.personalScope && route.query.intent === 'booking-change' && guestThread.value?.booking_id && guestThread.value.composer.channel === 'email')
const changeRequestSent = ref(false)
watch(() => `${props.threadId}:${String(route.query.intent)}`, () => { changeRequestSent.value = false })
const sendAt = ref<string | null>(null)
const actionError = ref<string | null>(null)
const readError = ref<string | null>(null)

type MessageItem = Extract<ConversationEntry, { type: 'message' }> & { sending?: boolean }
const failedDeliveries = (message: MessageItem) => message.deliveries.filter(delivery => delivery.status === 'failed')
const [DefineTeamDeliveryFailure, TeamDeliveryFailure] = createReusableTemplate<{ failures: ConversationDelivery[]; showReason?: boolean }>({ inheritAttrs: false })
type Row =
  | { type: 'day'; key: string; label: string }
  | { type: 'event'; key: string; text: string; agreement?: true }
  | { type: 'reservation'; key: string; to: string; text: string | null }
  | { type: 'run'; key: string; mine: boolean; runs: MessageItem[] }

/*
  A reply shows the moment it is sent, dimmed and "Sending" until the server
  has it. The attempt keeps its idempotency key until it succeeds, so sending
  the same words again after a failure is the same request, not a second one.
*/
const attempt = ref<{ key: string; body: string; photos: MessagePhotoDraft[] } | null>(null)
const sending = ref(false)
let settledReply: MessageIdentity | undefined
// Written messages wait here while the head loads or a reply sends, then join it in order.
const deferredCreates: { message: MessageIdentity; tail?: ConversationEntriesPage }[] = []
let reconcileRequested = false
let rebuildRequested = false
let reconciling = false
let accessRevision = 0

function reconcileThread(rebuild = false) {
  reconcileRequested = true
  rebuildRequested ||= rebuild
  void drainThreadChanges()
}

async function drainThreadChanges() {
  if (reconciling || pending.value || sending.value) return
  reconciling = true
  try {
    while (!pending.value && !sending.value) {
      const creates = deferredCreates.splice(0)
      const hasUnseenCreate = creates.some(({ message, tail }) => {
        if (tail && appendWrittenTail(tail, message)) return false
        const matches = (entry: ConversationEntry) => entry.type !== 'day' && entry.id === message.id && entry.sequence === message.sequence
        return !entries.value.some(matches) && !older.value.some(page => page.entries.some(matches))
      })
      if (!reconcileRequested && !hasUnseenCreate) break
      reconcileRequested = false
      const rebuild = rebuildRequested
      rebuildRequested = false
      await refresh(rebuild)
    }
  } finally {
    reconciling = false
  }
}
watch([pending, sending], () => { void drainThreadChanges() })

// The server's message for a reply that was on screen as a pending one takes its key, so it settles in place.
const settledKeys = ref<Record<string, string>>({})

// The reader's own side is on the right: the business in its inbox, the guest in theirs.
const mineSide = computed(() => props.personalScope ? 'guest' : 'business')

/** The server marks the first message of each run with its time; a run continues until the next mark. */
const rows = computed<Row[]>(() => {
  const current = thread.value
  if (!current) return []
  const items: Array<ConversationEntry | MessageItem> = []
  const seen = new Set<string>()
  let previousDay: string | undefined
  const currentIds = new Set(entries.value.map(item => item.id))
  for (const item of [...older.value.flatMap(page => page.entries).filter(item => !currentIds.has(item.id)), ...entries.value]) {
    if (seen.has(item.id)) continue
    if (item.type === 'day') {
      if (previousDay === item.label) continue
      previousDay = item.label
    }
    items.push(item)
    seen.add(item.id)
  }
  if (attempt.value && sending.value && !items.some(item => item.type === 'message' && settledKeys.value[item.id] === `pending:${attempt.value?.key}`)) {
    items.push({
      type: 'message', id: `pending:${attempt.value.key}`, sequence: Number.MAX_SAFE_INTEGER, side: mineSide.value, author: t('cms.you_08b041'), author_user_id: userId.value ?? null, author_kind: mineSide.value === 'guest' ? 'guest' : 'member', automatic: false, job: false, deliveries: [], sent_at: new Date().toISOString(),
      time: t('cms_metadata.messages.sending'), body: attempt.value.body || null, receipt: null, retryable: false, files: [], unshown_files: 0, sending: true,
      photos: attempt.value.photos.map((photo, at) => ({ id: `${attempt.value!.key}:${at}`, url: photo.url, thumbnail_url: photo.url, width: null, height: null })),
    })
  }
  const out: Row[] = []
  const { reservation } = current
  const oldest = items.find(item => item.type !== 'day')
  const to = props.reservationTo
  let reservationPending = Boolean(to && reservation && (!before.value || (oldest && oldest.sent_at <= reservation.at)))
  let day: string | undefined
  function placeReservation() {
    if (!reservationPending || !reservation || !to) return
    reservationPending = false
    if (day !== reservation.day.id) {
      day = reservation.day.id
      out.push({ type: 'day', key: day, label: reservation.day.label })
    }
    out.push({ type: 'reservation', key: 'reservation', to, text: reservation.confirmation?.text ?? null })
  }
  for (const [index, item] of items.entries()) {
    const key = settledKeys.value[item.id] ?? item.id
    if (item.type === 'day') {
      const next = items[index + 1]
      if (reservation && item.id !== reservation.day.id && next && next.type !== 'day' && next.sent_at > reservation.at) placeReservation()
      if (day !== item.id) out.push({ type: 'day', key, label: item.label })
      day = item.id
      continue
    }
    if (reservationPending && item.id === reservation?.confirmation?.message_id) {
      placeReservation()
      continue
    }
    if (reservation && item.sent_at > reservation.at) placeReservation()
    if (item.type === 'event') out.push({ type: 'event', key, text: item.text, ...(item.agreement ? { agreement: true as const } : {}) })
    else {
      const last = out.at(-1)
      const mine = userId.value != null && item.author_user_id === userId.value
      if (item.time === null && last?.type === 'run' && last.mine === mine && last.runs[0]!.author_user_id === item.author_user_id && last.runs[0]!.author === item.author) last.runs.push(item)
      else out.push({ type: 'run', key, mine, runs: [item] })
    }
  }
  placeReservation()
  return out
})

const initialOf = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?'
// A teammate's run carries their photo, as the participants list has it.
const imageOf = (userId: string | null) => userId === null ? null : thread.value?.participants.find(person => person.id === userId)?.image ?? null
const titleOf = (userId: string | null) => userId === null ? null : thread.value?.participants.find(person => person.id === userId && person.role === 'member')?.title ?? null
function messageActions(message: MessageItem, mine: boolean) {
  return [
    ...(props.personalScope ? [] : message.actions ?? []).flatMap(({ label, icon, action }) => {
      const document = action.kind === 'route' && action.presentation === 'dialog' ? action.document : undefined
      return document ? [{ label, icon, onSelect: () => { repairing.value = document } }] : []
    }),
    ...thread.value?.kind === 'team' && !message.automatic && !mine
      ? [{ get label() { return t('cms.report') }, icon: 'i-lucide-flag', onSelect: () => { reportError.value = null; reporting.value = message } }] : [],
  ]
}

const viewer = ref<MessagePhotoViewerState | null>(null)

const suggestionsOn = useSuggestedReplies(() => dashboard.organizationId.value)
const suggestions = ref<string[]>([])
const generationId = ref<string | null>(null)
const usedSuggestion = ref<{ generation_id: string; index: number } | null>(null)
const suggestionError = ref<string | null>(null)
const generatingSuggestions = ref(false)
const latestGuestMessage = computed(() => {
  if (!guestThread.value) return null
  const last = entries.value.findLast(item => item.type === 'message')
  return last?.type === 'message' && last.side === 'guest' && guestThread.value.kind === 'guest' ? last.id : null
})
watch(latestGuestMessage, () => { suggestions.value = []; suggestionError.value = null })
watch(draft, words => { if (!words.trim()) usedSuggestion.value = null })
function useSuggestion(option: string, index: number) {
  draft.value = option
  usedSuggestion.value = generationId.value ? { generation_id: generationId.value, index } : null
  suggestions.value = []
}
async function generateSuggestions() {
  const messageId = latestGuestMessage.value
  if (!messageId || !suggestionsOn.value || props.personalScope || generatingSuggestions.value) return
  const revision = accessRevision
  generatingSuggestions.value = true
  suggestions.value = []
  suggestionError.value = null
  try {
    const result = await dashboardApi(`${guestActions.value}/suggested-reply`, { method: 'POST', validate: isSuggestedReplies })
    if (revision !== accessRevision || latestGuestMessage.value !== messageId) return
    generationId.value = result.generation_id
    suggestions.value = result.suggestions
  } catch (err) {
    if (revision === accessRevision && latestGuestMessage.value === messageId) suggestionError.value = getErrorMessage(err, t('cms.suggested_replies_could_not_be_generated'))
  } finally {
    generatingSuggestions.value = false
  }
}

async function sendReply() {
  const body = draft.value.trim()
  const photos = chosen.value
  if (!thread.value || (!body && !photos.length) || sending.value) return
  if (sendAt.value) {
    sending.value = true
    actionError.value = null
    try {
      await dashboardApi(`${guestActions.value}/send-later`, { method: 'POST', body: { body, due_at: sendAt.value, ...(usedSuggestion.value ? { suggestion: usedSuggestion.value } : {}) }, validate: isScheduledMessageResponse })
      draft.value = ''
      usedSuggestion.value = null
      sendAt.value = null
      toast.add({ get title() { return t('cms.message_scheduled') }, color: 'success' })
    } catch (err) {
      actionError.value = getErrorMessage(err, t('cms.the_message_could_not_be_scheduled'))
    } finally {
      sending.value = false
    }
    return
  }
  if (attempt.value?.body !== body || !sameMessagePhotos(attempt.value.photos, photos)) {
    attempt.value = { key: crypto.randomUUID(), body, photos }
  }
  const current = attempt.value
  const revision = accessRevision
  sending.value = true
  actionError.value = null
  void scrollToLatest('instant')
  try {
    const { message } = await applicationFetch(path.value, {
      method: 'POST',
      body: photos.length ? messageReplyForm(body, photos, current.key, usedSuggestion.value)
        : { body, idempotency_key: current.key, ...(usedSuggestion.value && { suggestion: usedSuggestion.value }) },
      validate: (value): value is { message: MessageItem } => isRecord(value) && isConversationEntry(value.message) && value.message.type === 'message',
    })
    if (revision !== accessRevision || !data.value) return
    settledReply = message
    settledKeys.value = { ...settledKeys.value, [message.id]: `pending:${current.key}` }
    if (!entries.value.some(item => item.id === message.id)) {
      // A delayed live refresh may have captured the head before the send landed.
      const page = data.value
      if (pending.value) {
        clear()
        reconcileThread()
      }
      const listed = page.entries
      const at = listed.findIndex(entry => entry.type !== 'day' && entry.sequence > message.sequence)
      const previous = listed[at < 0 ? listed.length - 1 : at - 1]
      const sent = previous?.type === 'message' && previous.author_user_id === message.author_user_id && previous.author === message.author && previous.side === message.side
        ? message
        : { ...message, time: clockFormat.value.format(new Date(message.sent_at)) }
      data.value = {
        ...page,
        entries: at < 0 ? [...listed, sent] : [...listed.slice(0, at), sent, ...listed.slice(at)],
        page: { ...page.page, oldest: page.page.oldest ?? message.sequence, newest: Math.max(page.page.newest ?? 0, message.sequence) },
      }
    }
    if (requestingChange.value) changeRequestSent.value = true
    attempt.value = null
    draft.value = ''
    usedSuggestion.value = null
    chosen.value = []
  } catch (err) {
    if (revision !== accessRevision) return
    actionError.value = getErrorMessage(err, t('cms.failed_to_send_reply'))
    // The words and photos come back to the composer rather than vanishing with the bubble.
    if (!draft.value) draft.value = body
    if (!chosen.value.length) chosen.value = photos
  } finally {
    sending.value = false
  }
}

const chosen = useMessagePhotoDraft()

const reporting = ref<MessageItem | null>(null)
/** The guest's message a maintenance job is being made from. */
const repairing = ref<DashboardDocumentReference | null>(null)
function dismissRepair(destination?: string) {
  repairing.value = null
  if (destination && router.resolve(destination).path !== route.path) void router.replace(destination)
}
function taskCreated(message?: string) {
  if (message) toast.add({ title: message, color: 'success' })
}
watch(() => props.threadId, () => { repairing.value = null })
const reportSaving = ref(false)
const reportError = ref<string | null>(null)
const reportKeys = new Map<string, string>()
async function report(reason: string) {
  const message = reporting.value
  if (!message) return
  const key = reportKeys.get(message.id) ?? crypto.randomUUID()
  reportKeys.set(message.id, key)
  reportSaving.value = true
  reportError.value = null
  try {
    await dashboardApi(`/api/dashboard/team/threads/${encodeURIComponent(props.threadId)}/messages/${encodeURIComponent(message.id)}/report`, {
      method: 'POST', body: { reason, idempotency_key: key },
      validate: (value): value is { report: { id: string; status: 'open' } } =>
        isRecord(value) && isRecord(value.report) && typeof value.report.id === 'string' && value.report.status === 'open',
    })
    reportKeys.delete(message.id)
    reporting.value = null
  } catch (cause) { reportError.value = getErrorMessage(cause, t('cms.the_report_could_not_be_sent')) }
  finally { reportSaving.value = false }
}

// "Try again" sends the same reply under its own key, so one that did land is not sent twice.
const retrying = ref(false)
async function retry(messageId: string) {
  const revision = accessRevision
  retrying.value = true
  actionError.value = null
  try {
    await dashboardApi(`${guestActions.value}/operations/retry`, { method: 'POST', body: { message_id: messageId, idempotency_key: messageId }, validate: isConversationOperation })
    if (revision === accessRevision) await refresh()
  } catch (err) {
    actionError.value = getErrorMessage(err, t('cms.the_reply_could_not_be_sent_again'))
  } finally {
    retrying.value = false
  }
}

function clearAccess() {
  accessRevision++
  settledReply = undefined
  deferredCreates.length = 0
  reconcileRequested = false
  rebuildRequested = false
  resetTranscriptState()
  clear()
}

function resetTranscriptState() {
  older.value = []
  olderRequest?.abort()
  draft.value = ''
  chosen.value = []
  viewer.value = null
  attempt.value = null
  sendAt.value = null
  suggestions.value = []
}

// Changing language replaces presentation pages; the composer draft and selected photos remain intact.
watch(locale, () => {
  olderRequest?.abort()
  older.value = []
  olderError.value = null
  reconcileThread()
})

// The business sees a delivery receipt under its newest message only.
const newestBusinessId = computed(() => entries.value.findLast(entry => entry.type === 'message' && entry.side === 'business')?.id)

/**
 * A written message arrives with the end of this reader's transcript and joins
 * the head where the head ends at the message before it. An activity entry, or
 * a guest's first message in an Airbnb Support conversation, can change the
 * conversation's header, and a message written beside this reader's own reply
 * lands above it; those are read with the head.
 */
function appendWrittenTail(tail: ConversationEntriesPage, written: MessageIdentity): boolean {
  // Realtime tails use the native English representation. Other languages read the same canonical head in their own locale.
  if (locale.value !== 'en') return false
  if (!isConversationEntriesPage(tail)) throw new Error(t('cms.a_written_message_arrived_with_an_invalid_transcript_tail'))
  const head = data.value
  if (!head || tail.conversation_id !== props.threadId) return false
  const messages = tail.entries.filter(entry => entry.type !== 'day')
  const arrived = messages.at(-1)
  if (arrived?.type !== 'message' || arrived.id !== written.id || arrived.sequence !== written.sequence) return false
  if (head.conversation.kind === 'support' && arrived.side === 'guest') return false
  const last = head.entries.findLast(entry => entry.type !== 'day')
  if (last?.id === arrived.id) return true
  if (last?.id !== messages.at(-2)?.id) return false
  // With older messages before it, the tail's first message was marked without its predecessor.
  const anchor = tail.page.before === null ? messages[0]! : messages[1]
  if (!anchor) return false
  const from = anchor.id === arrived.id ? head.entries.length : head.entries.findIndex(entry => entry.id === anchor.id)
  if (from < 0) return false
  const at = tail.entries.findIndex(entry => entry.id === anchor.id)
  const day = anchor.id === arrived.id && tail.entries[at - 1]?.type === 'day' ? at - 1 : at
  data.value = {
    ...head,
    entries: [...head.entries.slice(0, from), ...tail.entries.slice(day)],
    page: { ...head.page, oldest: head.page.oldest ?? arrived.sequence, newest: Math.max(head.page.newest ?? 0, arrived.sequence) },
  }
  return true
}

watch(realtime.accessEnded, clearAccess, { flush: 'sync' })
watch(realtime.event, event => {
  if (!event) return
  const organization = conversationOrganization.value
  if (organization !== undefined && event.organization_id !== organization) return
  if (event.type === 'access.changed' && organization === undefined) return
  if (event.type === 'access.changed' || (event.type === 'CONVERSATION_LEAVE' && event.conversation_id === props.threadId && event.user_id === userId.value)) {
    clearAccess()
    if (event.type === 'access.changed') reconcileThread()
    return
  }
  if ((event.type !== 'MESSAGE_CREATE' && event.type !== 'MESSAGE_UPDATE') || event.scheduled || event.conversation_id !== props.threadId) return
  if (event.type === 'MESSAGE_CREATE' && event.message) {
    deferredCreates.push({ message: event.message, tail: event.tail })
    void drainThreadChanges()
    return
  }
  const oldest = older.value[0]?.page.oldest ?? transcriptPage.value?.oldest
  if (event.type === 'MESSAGE_UPDATE' && event.message && oldest != null && event.message.sequence < oldest) return
  reconcileThread(event.type === 'MESSAGE_UPDATE' && (!event.message || transcriptPage.value?.oldest == null || event.message.sequence < transcriptPage.value.oldest))
}, { flush: 'sync' })

watch(error, cause => {
  if (cause?.statusCode === 401 || cause?.statusCode === 403 || cause?.statusCode === 404) resetTranscriptState()
}, { flush: 'sync' })

watch(realtime.reconnectEpoch, () => {
  if (props.history.missedEvents()) reconcileThread(true)
}, { immediate: true })

const documentVisibility = useDocumentVisibility()

/*
  Opening a conversation reads it through to the newest message shown, while
  the page is visible: one position for this reader, never a GET that writes.
  Every stream item but a day header is a message; the reader's own are
  "You", and a conversation with only those has nothing to read.
*/
let readThrough: string | null = null
let markingRead = false
const readScope = computed(() => `${session.value.data?.user.id ?? ''}:${props.threadId}:${props.personalScope}`)
const newestShown = computed(() => entries.value.findLast(item => item.type !== 'day'))

async function readThroughNewest() {
  if (!import.meta.client || markingRead || documentVisibility.value !== 'visible' || pending.value) return
  const newest = newestShown.value
  if (!newest || newest.sequence <= (transcriptPage.value?.read_through ?? 0)) return
  const target = `${readScope.value}:${newest.id}`
  if (target === readThrough || newest.id === settledReply?.id || !entries.value.some(item =>
    item.type !== 'day' && (item.type !== 'message' || item.author_user_id !== userId.value))) return
  markingRead = true
  try {
    await applicationFetch(`${path.value}/read`, {
      method: 'POST', body: { message_id: newest.id },
      validate: (value): value is { read: true; last_read_message_id: string } => isRecord(value) && value.read === true && typeof value.last_read_message_id === 'string',
    })
    readThrough = target
    readError.value = null
    if (realtime.status.value !== 'open') refreshConversationUnread()
  } catch (cause) { readError.value = getErrorMessage(cause, t('cms.message_read_state_could_not_be_saved')) }
  finally {
    markingRead = false
    if (!readError.value && newestShown.value?.id !== newest.id) void readThroughNewest()
  }
}
watch([() => newestShown.value?.id, documentVisibility, pending, readScope], readThroughNewest, { immediate: true })

/*
  Following the conversation: it opens at the newest message; one arriving
  while someone reads back leaves them where they were, and one arriving at
  the end follows.
*/
const scroller = useTemplateRef<HTMLElement>('scroller')
async function scrollToLatest(behavior: ScrollBehavior = 'smooth') {
  await nextTick()
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior })
}
watch(scroller, element => { if (element) void scrollToLatest('instant') }, { flush: 'post' })
watch(() => newestShown.value?.id, () => {
  const el = scroller.value
  if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) void scrollToLatest()
})
</script>
