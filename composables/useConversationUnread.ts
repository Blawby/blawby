import type { DashboardInvalidationConnection } from '~/composables/useDashboardInvalidations'
import { useInboxUnread, usePersonalInboxUnread } from '~/lib/components/workspace/messages/inbox-unread'
import { unreadMailboxesSchema, type UnreadMailboxes } from '~/shared/inbox-screen'
import { authClient } from '~/lib/auth-client'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'

/** The Messages dot: whether the reader's Current mailbox holds an unread conversation, read with the inbox's own list. */
export function useConversationUnread(realtime: DashboardInvalidationConnection, organization: Readonly<Ref<{ id: string } | null>>,
  first?: { user_id: string; unread: UnreadMailboxes }) {
  const { state: context } = useDashboardOrganization()
  let initialContext = useNuxtApp().isHydrating ? context.value : null
  const session = authClient.useSession()
  const reader = computed(() => session.value.data?.user.id)
  const orgId = computed(() => organization.value?.id)
  const inbox = useInboxUnread(orgId)
  const route = useRoute()
  const personal = usePersonalInboxUnread()
  const error = shallowRef<unknown>(null)
  const personalMessages = computed(() => /^\/dashboard\/account\/messages(?:\/|$)/.test(route.path))
  const unread = computed(() => (orgId.value && !personalMessages.value ? inbox.value : personal.value) ?? false)
  const inboxRoute = computed(() => personalMessages.value || (dashboardOrganizationSlug(route.path) !== null && route.path.split('/')[3] === 'messages'))
  let revision = 0
  let queued = false
  let active = false
  let readConnectionEpoch = 0

  async function refresh() {
    revision++
    if (!import.meta.client || active) return
    active = true
    try {
      let started: number
      do {
        started = revision
        const workspace = orgId.value
        if (!reader.value || inboxRoute.value) break
        readConnectionEpoch = realtime.reconnectEpoch.value
        try {
          const response = await applicationFetch<UnreadMailboxes>('/api/messages', {
            query: { view: 'unread' },
            validate: (value): value is UnreadMailboxes => unreadMailboxesSchema.safeParse(value).success,
          })
          if (started === revision && workspace === orgId.value && !inboxRoute.value) {
            personal.value = response.account_has_unread
            if (workspace) {
              const mailbox = response.organizations.find(row => row.organization_id === workspace)
              if (!mailbox) throw new Error('The current workspace is missing from the unread mailboxes')
              inbox.value = mailbox.has_unread
            }
          }
          if (started === revision) error.value = null
        } catch (cause) {
          if (started === revision) error.value = cause
        }
      } while (started !== revision)
    } finally {
      active = false
    }
  }

  watch([reader, orgId, inboxRoute], () => {
    revision++
    error.value = null
    if (queued) return
    queued = true
    void nextTick(() => {
      queued = false
      if (reader.value && initialContext?.organization.userId === reader.value && initialContext === context.value && initialContext.organization.id === orgId.value) {
        if (!inboxRoute.value) inbox.value = initialContext.has_unread
        readConnectionEpoch = realtime.reconnectEpoch.value
        initialContext = null
        return
      }
      // An account page's HTML carries the mailboxes it was read for.
      const mailbox = orgId.value ? first?.unread.organizations.find(row => row.organization_id === orgId.value) : undefined
      if (first && reader.value === first.user_id && !inboxRoute.value && (!orgId.value || mailbox)) {
        personal.value = first.unread.account_has_unread
        if (mailbox) inbox.value = mailbox.has_unread
        readConnectionEpoch = realtime.reconnectEpoch.value
        first = undefined
        return
      }
      first = undefined
      void refresh()
    })
  }, { immediate: true, flush: 'sync' })

  watch(realtime.event, event => {
    if (!event || (orgId.value && !personalMessages.value && event.organization_id !== orgId.value)) return
    if (event.type === 'MESSAGE_UPDATE' && event.scheduled) return
    if ((event.type === 'MESSAGE_ACK' || event.type === 'CONVERSATION_LEAVE') && event.user_id !== reader.value) return
    if (event.type === 'access.changed') inbox.value = null
    if (['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_ACK', 'CONVERSATION_LEAVE', 'access.changed'].includes(event.type)) void refresh()
  }, { flush: 'sync' })
  watch(realtime.reconnectEpoch, epoch => { if (epoch > readConnectionEpoch) void refresh() })
  watch(realtime.accessEnded, () => { revision++; personal.value = null }, { flush: 'sync' })
  return { unread, refresh, error, unavailable: computed(() => Boolean(error.value) || realtime.status.value === 'failed') }
}
