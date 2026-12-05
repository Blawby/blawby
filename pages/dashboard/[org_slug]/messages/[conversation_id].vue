<template>
  <CatalogScreenPage id="organization-messages-thread" index auto-open-once :endpoint="endpoint" @saved="removeInboxConversation?.(threadId)" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { removeInboxConversationKey } from '~/lib/components/workspace/messages/guest-thread-client'

definePageMeta({ layout: 'dashboard', tab: 'messages', key: route => `${route.params.org_slug ?? 'account'}:${route.params.conversation_id}` })

// The conversation as the server's thread document: its transcript, composer and sheet, for a business or a guest's own account.
// It saves a change only by leaving the conversation, which the list then drops.
const route = useRoute()
const removeInboxConversation = inject(removeInboxConversationKey)
const threadId = computed(() => String(route.params.conversation_id))
const endpoint = computed(() => `/api/messages/${encodeURIComponent(threadId.value)}/screen?` + new URLSearchParams({
  ...(route.params.org_slug === undefined ? { scope: 'account' } : { org: String(route.params.org_slug) }),
  ...(typeof route.query.intent === 'string' ? { intent: route.query.intent } : {}),
}))
</script>
