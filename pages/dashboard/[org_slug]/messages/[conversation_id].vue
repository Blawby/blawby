<template>
  <DashboardIndexPanel id="organization-messages-thread" :title="conversation?.title ?? $t('cms.conversation')" fill :auto-open="reservationOpened || route.query.intent === 'booking-change' ? null : reservationTo">
    <!-- Airbnb's thread header: who is in it, what it is about, and one way into "In this conversation". No row of buttons. -->
    <template v-if="conversation" #center>
      <button type="button" class="me-auto flex min-w-0 items-center gap-3 overflow-hidden rounded-full py-1 pe-2 text-left hover:bg-elevated" :data-thread-id="conversation.id" :aria-label="$t('cms.in_this_conversation')" @click="sheetOpen = true">
        <span class="flex shrink-0 -space-x-3">
          <InboxAvatar v-for="(person, index) in headerPeople" :key="index" :name="person.name" :initial="[...person.name.trim()][0]?.toUpperCase() ?? ''" :image="person.image" :support="conversation.kind === 'support'" size="sm" class="ring-2 ring-default" />
        </span>
        <span class="min-w-0">
          <span class="block truncate text-xl font-semibold text-highlighted">{{ conversation.title }}</span>
          <!-- A class or experience date's conversation says which date it is. -->
          <span v-if="conversation.session" class="block truncate text-sm text-muted">{{ conversation.session.when }}</span>
        </span>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </button>
    </template>
    <!-- Sent and upcoming messages for this guest, one round button beside the header rather than a row above the composer. -->
    <template v-if="scheduledTo || sessionTo" #right>
      <!-- The session it is about: who is going, and each guest's own conversation. -->
      <UTooltip v-if="sessionTo" :text="$t('cms.open_the_session')">
        <UButton :to="sessionTo" icon="i-lucide-calendar" color="neutral" variant="soft" square class="size-10 justify-center rounded-full" :aria-label="$t('cms.open_the_session')" />
      </UTooltip>
      <UTooltip v-if="scheduledTo" :text="$t('cms.sent_and_upcoming')">
        <UButton :to="scheduledTo" icon="i-lucide-clock" color="neutral" variant="soft" square class="size-10 justify-center rounded-full" :aria-label="$t('cms.sent_and_upcoming')" />
      </UTooltip>
    </template>

    <UAlert v-if="doneError" color="error" variant="soft" :title="$t('cms.done_could_not_be_saved')" :description="getErrorMessage(doneError, $t('cms.the_request_failed'))" class="mx-4 mb-2" />
    <OrderPanel v-if="!personalScope && conversation?.order_id" :key="conversation.order_id" :conversation-id="threadId" class="mx-4 mb-3" @updated="refresh()" />
    <ConversationThread :key="threadId" :thread-id="threadId" :history="history" :personal-scope="personalScope" :reservation-to="reservationTo" :closing="closing" @done="done" @accept="accept" @decline="declining = $event" />
    <DashboardListItemDialog :open="declining !== null" :title="$t('cms.can_t_do_it')" :save-label="$t('cms.hand_it_on')" :saving="closing" :error="doneError ? getErrorMessage(doneError, $t('cms.the_clean_could_not_be_handed_on')) : null" @update:open="value => { if (!value) declining = null }" @save="decline">
      <p class="mb-3 text-sm text-muted">{{ $t('cms.it_goes_to_the_home_s_next_cleaner_or_back_to_the') }}</p>
      <UTextarea v-model="declineReason" variant="none" :rows="3" :maxlength="500" :placeholder="$t('cms.why_optional')" class="w-full" />
    </DashboardListItemDialog>
    <TurnoverChecklistSheet v-if="checklist" :key="checklist.path" v-model:open="checklistOpen" :checklist="checklist.checklist" :path="checklist.path" @done="checklist = null; refresh()" />
    <ConversationSheet v-if="data" v-model:open="sheetOpen" v-model:manage-guests="manageGuests" :can-manage-guests="canManageGuests" :booking-party="bookingParty" :page="data" :history="history" :on-left="left" :booking-to="reservationTo" @moved="moved" @participants-changed="refresh()" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ConversationThread from '~/lib/components/workspace/messages/ConversationThread.vue'
import ConversationSheet from '~/lib/components/workspace/messages/ConversationSheet.vue'
import InboxAvatar from '~/lib/components/workspace/messages/InboxAvatar.vue'
import OrderPanel from '~/components/dashboard/OrderPanel.vue'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import TurnoverChecklistSheet from '~/lib/components/workspace/messages/TurnoverChecklistSheet.vue'
import { isTaskChecklist, type TaskChecklist } from '~/shared/turnover-checklist'
import { removeInboxConversationKey } from '~/lib/components/workspace/messages/guest-thread-client'
import { accountReservationPath, guestConversationPath } from '~/shared/messages-contract'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'messages', key: route => `${route.params.org_slug ?? 'account'}:${route.params.conversation_id}` })

const route = useRoute()
const router = useRouter()
const personalScope = route.params.org_slug === undefined
const listPath = personalScope ? '/dashboard/account/messages' : `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/messages`
const removeInboxConversation = inject(removeInboxConversationKey)
const threadId = computed(() => String(route.params.conversation_id))
const history = useConversation(threadId, personalScope)
const { data, refresh } = history.request
const conversation = computed(() => data.value?.conversation)
const headerPeople = computed(() => {
  const page = data.value
  if (!page) return []
  const { kind, participants, title } = page.conversation
  if (kind !== 'guest') return participants.slice(0, 3)
  const counterparts = participants.filter(person => person.role !== page.viewer_role)
  return counterparts.length ? counterparts.slice(0, 3) : [{ name: title, image: null }]
})
const scheduledTo = computed(() => !personalScope && conversation.value && conversation.value.kind !== 'team' ? {
  path: `${listPath}/scheduled`,
  query: { ...route.query, conversation_id: threadId.value },
} : null)
const sessionTo = computed(() => {
  const session = conversation.value?.session
  if (personalScope || !session) return null
  return `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/calendar/sessions/${encodeURIComponent(session.id)}?${new URLSearchParams({ date: session.date, product_id: session.product_id })}`
})
const sheetOpen = ref(false)
const manageGuests = ref(false)
const bookingParty = ref<'clients' | 'guests'>()
const canManageGuests = computed(() => Boolean(data.value?.capabilities.can_invite_guest || conversation.value?.participants.some(person => person.can_remove)))
// The reservation's Manage guests row opens this thread on the sheet that does it.
watch(() => [route.query.manage, canManageGuests.value] as const, ([party, can]) => {
  if ((party !== 'clients' && party !== 'guests') || !can) return
  bookingParty.value = party
  manageGuests.value = true
  sheetOpen.value = true
  void navigateTo({ query: { ...route.query, manage: undefined }, replace: true })
}, { immediate: true })
const level = useRouteLevel()
// The reservation's panel is this conversation's child, so the thread stays beside it.
const reservationTo = computed(() => {
  const bookingId = conversation.value?.booking_id
  if (!bookingId) return null
  if (personalScope) return accountReservationPath(threadId.value)
  const thread = guestConversationPath(String(route.params.org_slug), threadId.value)
  return `${thread}/reservation/${encodeURIComponent(bookingId)}`
})
const reservationOpened = ref(false)
watch(level.child, child => { if (child !== null) reservationOpened.value = true }, { immediate: true })

// A job is done in one tap; its conversation then shows "Done" as the person's own message.
// A turnover at a home with a checklist opens the checklist instead, read as the job stands now.
const closing = ref(false)
const doneError = ref<unknown>(null)
const checklist = ref<{ checklist: TaskChecklist; path: string } | null>(null)
const checklistOpen = ref(false)
async function done(messageId: string) {
  const taskId = data.value?.job_actions?.[messageId]
  if (!taskId || !conversation.value || closing.value) return
  closing.value = true
  doneError.value = null
  const path = `/api/organizations/${encodeURIComponent(conversation.value.organization_id)}/tasks/${encodeURIComponent(taskId)}`
  try {
    const { task } = await applicationFetch(path, { validate: (value: unknown): value is { task: { id: string; checklist: TaskChecklist | null } } => isRecord(value) && isRecord(value.task) && value.task.id === taskId && (value.task.checklist === null || isTaskChecklist(value.task.checklist)) })
    if (task.checklist) {
      checklist.value = { checklist: task.checklist, path: `${path}/complete` }
      checklistOpen.value = true
      return
    }
    await applicationFetch(`${path}/complete`, { method: 'POST', body: {}, validate: (value: unknown): value is { task: { id: string } } => isRecord(value) && isRecord(value.task) && value.task.id === taskId })
    await refresh()
  } catch (cause) {
    doneError.value = cause
  } finally {
    closing.value = false
  }
}

// A clean given to you: accept it, or hand it on with a reason.
const declining = ref<string | null>(null)
const declineReason = ref('')
async function respond(messageId: string, action: 'accept' | 'decline', body: Record<string, unknown>) {
  const job = data.value?.job_responses?.[messageId]
  if (!job || !conversation.value || closing.value) return
  closing.value = true
  doneError.value = null
  try {
    await applicationFetch(`/api/organizations/${encodeURIComponent(conversation.value.organization_id)}/tasks/${encodeURIComponent(job.task_id)}/${action}`, { method: 'POST', body: { version: job.version, ...body },
      validate: (value: unknown): value is { task: { id: string } } => isRecord(value) && isRecord(value.task) && value.task.id === job.task_id })
    declining.value = null
    declineReason.value = ''
    await refresh()
  } catch (cause) {
    doneError.value = cause
  } finally {
    closing.value = false
  }
}
const accept = (messageId: string) => respond(messageId, 'accept', {})
const decline = () => declining.value ? respond(declining.value, 'decline', { reason: declineReason.value.trim() || null }) : undefined

async function left() {
  removeInboxConversation?.(threadId.value)
  await router.push({ path: listPath, query: route.query })
}

async function moved(transition: string) {
  if (transition === 'archive' || transition === 'block') await left()
  else await refresh()
}

useSeoMeta({ title: () => t('cms.conversation_blawby'), robots: 'noindex, nofollow' })
</script>
