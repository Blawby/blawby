<template>
  <div class="space-y-6 rounded-lg border border-default bg-default p-6">
    <h1 class="text-xl font-semibold">{{ $t('cms.connection_failed') }}</h1>
    <UAlert color="error" variant="soft" :description="message" />
    <div v-if="isInvalidClient" class="space-y-3 rounded-md border border-default bg-elevated p-4 text-sm text-muted">
      <p class="font-medium text-default">{{ $t('cms.connecting_an_ai_assistant') }}</p>
      <p> {{ $t('cms.if_this_occurred_while_reconnecting_chatgpt_claude_or_another_mcp_client_your') }} </p>
      <ol class="list-decimal list-inside space-y-1">
        <li>{{ $t('cms.remove_the_existing_blawby_action_or_connector_in_your_ai_assistant_settings') }}</li>
        <li><i18n-t keypath="cms.add_a_new_connection_using_the_mcp_server_url_content_1" scope="global"><template #content_1><code class="rounded bg-muted/20 px-1 py-0.5 font-mono text-xs text-default">{{ mcpUrl }}</code></template></i18n-t></li>
      </ol>
      <div class="pt-1">
        <UButton to="/docs/mcp-setup" variant="outline" size="sm" icon="i-lucide-external-link">{{ $t('cms.view_mcp_setup_guide') }}</UButton>
      </div>
    </div>
    <UButton to="/dashboard" block>{{ $t('cms.return_to_dashboard') }}</UButton>
  </div>
</template>

<script setup lang="ts">
import { oauthErrorMessage } from '~/shared/oauth-error'
const { t } = useI18n()

definePageMeta({ layout: 'access', auth: false })
useSeoMeta({ title: () => t('cms.connection_failed_blawby'), robots: 'noindex, nofollow' })
const route = useRoute()
const platformDomain = useRuntimeConfig().public.platformDomain
const mcpUrl = new URL('/api/mcp', platformDomain).href
const isInvalidClient = computed(() => route.query.error === 'invalid_client')
const message = computed(() => oauthErrorMessage(route.query.error, route.query.error_description)
  || 'The provider connection failed. Return to Settings → Integrations and start Connect again.')
</script>
