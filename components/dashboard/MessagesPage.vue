<template>
  <DashboardIndexPanel :id="personal ? 'account-messages' : 'organization-messages'" :title="screen?.title ?? ''"
    :auto-open="autoOpen" fill owns-header>
    <div class="flex min-h-0 flex-1 flex-col" :data-conversation-list-hydrated="mounted">
      <ExpoScreenEntry screen="layout" :document-path="reference.endpoint" :refresh-key="refreshKey" @loaded="loaded" />
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoScreenEntry from './ExpoScreenEntry.vue'
import { removeInboxConversationKey } from '~/lib/components/workspace/messages/guest-thread-client'
import { useInboxUnread, usePersonalInboxUnread } from '~/lib/components/workspace/messages/inbox-unread'
import type { LayoutDocument } from '~/shared/dashboard-layout'
import { inboxScreenFilters, inboxScreenLink } from '~/shared/inbox-screen'
import { authClient } from '~/lib/auth-client'

const route = useRoute()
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
const screen = shallowRef<LayoutDocument['screen']>()
const refreshKey = ref(0)
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const realtime = useDashboardInvalidations()
const organization = useDashboardOrganization()
const badge = useInboxUnread(organization.organizationId)
const personalBadge = usePersonalInboxUnread()
const canAutoOpen = ref(true)
const autoOpen = computed(() => canAutoOpen.value && route.path === listPath.value && !route.query.settings && !route.query.search ? screen.value?.auto_open ?? null : null)

function loaded(document: Pick<LayoutDocument, 'screen' | 'has_unread'>) {
  screen.value = document.screen
  if (typeof document.has_unread === 'boolean') (personal.value ? personalBadge : badge).value = document.has_unread
  canAutoOpen.value = true
}
provide(removeInboxConversationKey, () => {
  canAutoOpen.value = false
  refreshKey.value++
})

watch(realtime.event, async event => {
  if (!event || (!personal.value && event.organization_id !== organization.organizationId.value)) return
  if ('scheduled' in event && event.scheduled) return
  if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== viewer.value) return
  if (event.type !== 'access.changed' && event.type !== 'CONVERSATION_LEAVE' && !('conversation_id' in event)) return
  if (event.type === 'CONVERSATION_LEAVE' && route.params.conversation_id === event.conversation_id) {
    canAutoOpen.value = false
    await navigateTo({ path: listPath.value, query: route.query }, { replace: true })
  }
  refreshKey.value++
})
watch(realtime.accessEnded, () => { screen.value = undefined; (personal.value ? personalBadge : badge).value = null }, { flush: 'sync' })
useSeoMeta({ title: 'Messages | Blawby', robots: 'noindex, nofollow' })
</script>
