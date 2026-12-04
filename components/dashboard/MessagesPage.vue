<template>
  <DashboardIndexPanel :id="personal ? 'account-messages' : 'organization-messages'" :title="screen?.title ?? ''"
    :auto-open="autoOpen" fill class="dashboard-themed" :style="theme">
    <template #toolbar>
      <DashboardLayoutNode v-if="screen" :node="screen.layout.header" :styles="screen.layout.styles" @action="perform" />
    </template>
    <DashboardEmptyState v-if="failure" :failure="failure" title="Messages could not be loaded" :description="getErrorMessage(failure, 'The request failed')">
      <template #actions><UButton color="error" variant="soft" @click="reload">Retry</UButton></template>
    </DashboardEmptyState>
    <div v-if="screen" class="min-h-0 flex-1 overflow-y-auto" :data-conversation-list-hydrated="mounted"
      @pointerover="readAhead" @focusin="readAhead">
      <DashboardLayoutNode :node="screen.layout.body" :styles="screen.layout.styles" @action="perform" />
    </div>
    <DashboardContentLoading v-if="pending && !screen" label="Loading messages" />
    <DashboardLayoutDialog v-if="dialog" :reference="dialog" :viewer="viewer" @dismiss="closeDialog" @action="perform" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardLayoutNode from './DashboardLayoutNode.vue'
import DashboardLayoutDialog from './DashboardLayoutDialog.vue'
import { removeInboxConversationKey } from '~/lib/components/workspace/messages/guest-thread-client'
import { useInboxUnread, usePersonalInboxUnread } from '~/lib/components/workspace/messages/inbox-unread'
import { useTeamGroupLeaveRequest } from '~/lib/components/workspace/messages/team-thread-client'
import { dashboardThemeStyle } from '~/shared/dashboard-presentation'
import type { DashboardLayoutAction } from '~/shared/dashboard-layout'
import { inboxScreenFilters, inboxScreenLink } from '~/shared/inbox-screen'
import { authClient } from '~/lib/auth-client'
import { getErrorMessage } from '~/utils/errors'

const route = useRoute()
const router = useRouter()
const slug = computed(() => typeof route.params.org_slug === 'string' ? route.params.org_slug : null)
const personal = computed(() => slug.value === null)
const listPath = computed(() => inboxScreenLink(slug.value).to)
const reference = computed(() => {
  const query = new URL(route.fullPath, 'https://blawby.invalid').searchParams
  query.delete('settings')
  return inboxScreenLink(slug.value, inboxScreenFilters(query)).document
})
const member = authClient.useSession()
const viewer = computed(() => member.value.data?.user.id)
const { screen, current, result, clear, perform: run, actionError } = useDashboardLayoutScreen(reference, viewer)
const { error, pending, refresh } = result
const localError = shallowRef<unknown>()
const failure = computed(() => error.value || actionError.value || localError.value)
const theme = computed(() => screen.value && dashboardThemeStyle(screen.value.presentation))
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const realtime = useDashboardInvalidations()
const organization = useDashboardOrganization()
const badge = useInboxUnread(organization.organizationId)
const personalBadge = usePersonalInboxUnread()
const leave = useTeamGroupLeaveRequest()
const canAutoOpen = ref(true)
const autoOpen = computed(() => canAutoOpen.value && route.path === listPath.value && !route.query.settings && !route.query.search && !pending.value ? screen.value?.auto_open ?? null : null)

const dialog = computed(() => {
  if (!route.query.settings) return undefined
  const controls = screen.value?.layout.header.children?.flatMap(row => row.children ?? [])
  for (const control of controls ?? []) {
    const action = control.action
    if (action?.kind === 'route' && action.presentation === 'dialog' && router.resolve(action.to).query.settings === route.query.settings) return action.document
  }
  return undefined
})
function closeDialog() {
  const { settings: _settings, ...query } = route.query
  void router.replace({ path: route.path, query })
}
async function perform(action: DashboardLayoutAction) {
  if (action.kind === 'append' || action.kind === 'submit') return run(action)
  if (action.kind !== 'route') throw new Error('Unsupported inbox action ' + action.kind)
  return router[action.replace ? 'replace' : 'push'](action.to)
}
watch([current, personal], ([value, account]) => {
  if (typeof value?.has_unread === 'boolean') (account ? personalBadge : badge).value = value.has_unread
}, { immediate: true })
const prefetch = useConversationPrefetch(personal.value)
function readAhead(event: Event) {
  const id = event.target instanceof Element && event.target.closest<HTMLElement>('[data-thread-row]')?.dataset.threadRow
  if (id) prefetch(id)?.catch(error => { localError.value = error })
}
async function reload() {
  actionError.value = undefined
  localError.value = undefined
  await refresh({ dedupe: 'cancel' })
}
provide(removeInboxConversationKey, () => {
  canAutoOpen.value = false
  void refresh({ dedupe: 'cancel' }).finally(() => { canAutoOpen.value = true })
})

watch(realtime.event, async event => {
  if (!event || (!personal.value && event.organization_id !== organization.organizationId.value)) return
  if ('scheduled' in event && event.scheduled) return
  if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== viewer.value) return
  if (event.type === 'access.changed' || event.type === 'CONVERSATION_LEAVE') clear()
  else if (!('conversation_id' in event)) return
  if (event.type === 'CONVERSATION_LEAVE' && route.params.conversation_id === event.conversation_id && leave.value !== event.conversation_id) {
    clearNuxtData('messages:' + (personal.value ? 'account:' + viewer.value : organization.organizationId.value) + ':' + event.conversation_id)
    canAutoOpen.value = false
    try { await navigateTo({ path: listPath.value, query: route.query }, { replace: true }) }
    catch (error) { localError.value = error }
  }
  await refresh({ dedupe: 'cancel' })
  canAutoOpen.value = true
})
watch(realtime.accessEnded, () => { clear(); (personal.value ? personalBadge : badge).value = null }, { flush: 'sync' })
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0) void refresh() })
useSeoMeta({ title: 'Messages | Blawby', robots: 'noindex, nofollow' })
await result
</script>
