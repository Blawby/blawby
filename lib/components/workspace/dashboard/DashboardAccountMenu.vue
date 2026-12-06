<template>
  <UButton
    :to="ACCOUNT_SETTINGS_DESTINATION.to"
    color="neutral"
    variant="ghost"
    square
    :avatar="{ src: renderedUser?.image ?? undefined, alt: displayName, size: 'md' }"
    :aria-label="$t('cms.account_value_1', { value_1: displayName })"
    data-testid="dashboard-account-link"
  />
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { ACCOUNT_SETTINGS_DESTINATION } from '~/shared/account-screen'
// A plain link, not a menu. Everything the old dropdown held — usage, settings,
// help, docs, log out — is on the account profile page or in the menu slideover,
// so an avatar that opens a menu that only relinks to those was a layer of
// indirection with nothing of its own to say.
const session = authClient.useSession()
// The server names the reader in the first paint; the session takes over once the browser has it.
const { data: firstPaint } = await useAsyncData('dashboard:account', async () => {
  if (!import.meta.server) return null
  const provider = useRequestEvent()?.context.dashboardDocumentProvider as { account(): Promise<{ name: string; email: string; image: string | null }> } | undefined
  return await provider?.account() ?? null
})
const renderedUser = computed(() => session.value.data?.user ?? firstPaint.value)
const displayName = computed(() => renderedUser.value?.name || renderedUser.value?.email || '')
</script>
