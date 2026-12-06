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
// Better Auth's Nuxt form reads the session during SSR, so the first paint already names the reader.
const { data: sessionData } = await authClient.useSession(useFetch)
const renderedUser = computed(() => sessionData.value?.user ?? null)
const displayName = computed(() => renderedUser.value?.name || renderedUser.value?.email || '')
</script>
