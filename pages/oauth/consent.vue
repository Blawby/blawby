<template>
  <div>

      <AuthOAuthClientPairing :client-name="clientName" :client-icon="clientIcon" />

      <!-- Header -->
      <div class="mb-6">
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">
          {{ $t('cms.value_1_wants_to_access_your_blawby_account', { value_1: clientName || $t('cms.this_app') }) }} </h1>
        <!-- A CIMD client names itself; the host of its client_id is the part nobody else can claim. -->
        <p v-if="clientHost" class="mt-1 text-sm text-muted">{{ clientHost }}</p>
      </div>

      <!-- Signed-in account -->
      <div v-if="currentUser" class="mb-6">
        <p class="text-sm text-muted"> {{ $t('cms.logged_in_as') }} <span v-if="currentUser.name" class="text-default font-medium">{{ currentUser.name }} · </span>
          <span class="text-default font-medium">{{ currentUser.email }}</span>.
          <button
            type="button"
            class="text-primary hover:underline ml-1"
            :disabled="switchingAccount"
            @click="switchAccount"
          >
            {{ switchingAccount ? $t('cms.signing_out') : $t('cms.not_you') }}
          </button>
        </p>
      </div>

      <!-- Permissions -->
      <div class="mb-8">
        <p class="text-sm font-bold text-default mb-4"> <i18n-t keypath="cms.you_agree_that_content_1_will_be_able_to" scope="global"><template #content_1><span class="font-bold">{{ clientName || $t('cms.this_app_d2c823') }}</span></template></i18n-t> </p>

        <div class="space-y-5">
          <div
            v-for="group in permissionGroups"
            :key="group.title"
            class="flex items-start gap-3"
          >
            <PlatformIcon :name="group.icon" class="size-5 text-default shrink-0 mt-0.5" />
            <div>
              <p class="text-sm font-bold text-default">{{ group.title }}</p>
              <ul class="mt-1 space-y-0.5 list-disc pl-4">
                <li
                  v-for="item in group.items"
                  :key="item"
                  class="text-sm text-muted"
                >
                  {{ item }}
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <!-- Actions -->
      <UAlert v-if="error" role="alert" class="mb-4" color="error" variant="soft" :description="error" />

      <UButton id="oauth-consent-agree" size="lg" block :loading="accepting" :disabled="denying || switchingAccount" @click="accept"> {{ $t('cms.agree') }} </UButton>

      <UButton id="oauth-consent-cancel" color="neutral" variant="ghost" size="sm" block class="mt-3" :loading="denying" :disabled="accepting || switchingAccount" @click="deny"> {{ $t('cms.cancel') }} </UButton>

      <!-- The client's own policy, when it registered one; Blawby's terms are on the sign-in screen. -->
      <p v-if="clientPolicy" class="mt-6 text-xs text-dimmed"> <i18n-t keypath="cms.to_learn_more_about_how_value_1_collects_uses_shares_and_protects" scope="global"><template #value_1>{{ clientName || $t('cms.this_app_d2c823') }}</template><template #content_1><a :href="clientPolicy" target="_blank" rel="noopener noreferrer" class="font-medium underline underline-offset-2 hover:text-default transition-colors">{{ $t('cms.value_1_privacy_policy', { value_1: clientName || $t('cms.this_app') }) }}</a></template></i18n-t> </p>

  </div>
</template>

<script setup lang="ts">
import { $fetch } from 'ofetch'
import type { PlatformIconName } from '~/components/platform/PlatformIcon.vue'
import { authClient } from '~/lib/auth-client'
import { fetchOAuthClientPrelogin, isLapsedOAuthRequest, oauthContinuationDestination } from '~/shared/auth/oauth-login'
const { t } = useI18n()


definePageMeta({ layout: 'access', auth: false })

useSeoMeta({ robots: 'noindex, nofollow' })

const route = useRoute()
const nuxtApp = useNuxtApp()

// ── Client metadata ───────────────────────────────────────────────────────────
const clientName = ref<string | null>(null)
const clientIcon = ref<string | null>(null)
const clientPolicy = ref<string | null>(null)
const session = authClient.useSession()
const currentUser = computed(() => session.value.data?.user ?? null)
const clientHost = computed(() => {
  const clientId = route.query.client_id
  return typeof clientId === 'string' && URL.canParse(clientId) ? new URL(clientId).host : null
})

onMounted(async () => {
  try {
    const client = await fetchOAuthClientPrelogin(route.query.client_id, window.location.search.slice(1))
    clientName.value = client?.clientName ?? null
    clientIcon.value = client?.logoUri ?? null
    clientPolicy.value = client?.policyUri ?? null
  } catch (cause) {
    // A tab opened after its request lapsed cannot name the app; it says at once how to start again.
    if (isLapsedOAuthRequest(cause)) {
      error.value = t('cms.oauth_consent_restart_from_original_app')
      return
    }
    error.value = t('cms.something_went_wrong_please_try_again')
    await nuxtApp.callHook('vue:error', cause, null, 'oauth-consent-client')
  }
})

// ── Permission groups ─────────────────────────────────────────────────────────
// Better Auth writes the scope it will grant into this query before redirecting here
// (the client's or the provider's list when the request named none), so the page never guesses one.
const requestedScopes = computed(() => {
  const raw = route.query.scope
  return typeof raw === 'string' ? raw.split(' ').filter(Boolean) : []
})

const permissionGroups = computed(() => {
  const scopes = new Set(requestedScopes.value)
  const groups: Array<{ icon: PlatformIconName, title: string, items: string[] }> = []

  if (scopes.has('openid') || scopes.has('email')) {
    groups.push({
      icon: 'shield-user',
      get title() { return t('cms.verify_your_identity') },
      get items() { return [scopes.has('openid') && t('cms.oauth_scope_identity'), scopes.has('email') && t('cms.oauth_scope_email')].filter((item): item is string => Boolean(item)) },
    })
  }

  if (scopes.has('tenant')) {
    groups.push({
      icon: 'layout-grid',
      get title() { return t('cms.access_your_blawby_workspace') },
      get items() { return [t('cms.oauth_scope_content'), t('cms.oauth_scope_media'), t('cms.oauth_scope_customers'), t('cms.oauth_scope_bookings'), t('cms.oauth_scope_payments'), t('cms.oauth_scope_reviews')] },
    })
  }

  if (scopes.has('offline_access')) {
    groups.push({
      icon: 'key-round',
      get title() { return t('cms.keep_this_connection_active') },
      get items() { return [t('cms.oauth_scope_offline')] },
    })
  }

  // Better Auth refuses any scope the provider does not list (openid, email, offline_access, tenant) before consent.
  return groups
})

// ── Actions ───────────────────────────────────────────────────────────────────
const accepting = ref(false)
const denying = ref(false)
const error = ref<string | null>(null)
const switchingAccount = ref(false)

/**
 * Sign out the current session and go straight to the sign-in form for a
 * different account — skips the oauth/login "Continue as X" confirmation
 * step entirely since we already know it's not this user.
 */
async function switchAccount() {
  switchingAccount.value = true
  try {
    // Better Auth resolves with { error } rather than throwing, so a failed
    // sign-out arrives as a value and a catch never sees it. Navigating on
    // past it lands the user on a sign-in form with their session intact.
    const { error: signOutError } = await authClient.signOut()
    if (signOutError) {
      error.value = t('cms.could_not_sign_out_please_try_again')
      switchingAccount.value = false
      return
    }
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.could_not_sign_out_please_try_again'))
    switchingAccount.value = false
    return
  }
  window.location.href = `/oauth/login${route.fullPath.slice(route.path.length)}`
}

async function submitConsent(accept: boolean) {
  error.value = null
  try {
    const result = await $fetch('/api/auth/oauth2/consent', {
      method: 'POST',
      body: { accept, oauth_query: window.location.search.slice(1) },
    })
    const destination = oauthContinuationDestination(result)
    if (!destination) {
      error.value = t('cms.the_authorization_server_did_not_send_us_anywhere_to_continue_start_the')
      return
    }
    window.location.href = destination
  } catch (cause) {
    // Better Auth's other answers are protocol codes, never shown as they are.
    if (!isLapsedOAuthRequest(cause)) {
      error.value = t('cms.something_went_wrong_please_try_again')
      await nuxtApp.callHook('vue:error', cause, null, 'oauth-consent-decision')
      return
    }
    error.value = clientName.value
      ? t('cms.oauth_consent_restart_from_client', { client: clientName.value })
      : t('cms.oauth_consent_restart_from_original_app')
  }
}

async function accept() {
  if (switchingAccount.value || denying.value || accepting.value) return
  accepting.value = true
  try {
    await submitConsent(true)
  } finally {
    accepting.value = false
  }
}

async function deny() {
  if (switchingAccount.value || accepting.value || denying.value) return
  denying.value = true
  try {
    await submitConsent(false)
  } finally {
    denying.value = false
  }
}
</script>
