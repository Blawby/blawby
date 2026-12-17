<template>
  <div>

      <!-- Header -->
      <div class="mb-6">
        <img src="/platform/blawby.svg" :alt="$t('cms.blawby_logo')" width="32" height="32" class="h-8 mb-4">
        <h1 class="text-2xl font-bold text-default tracking-tight mt-0.5">
          {{ $t('cms.value_1_wants_to_access_your_blawby_account', { value_1: clientName || $t('cms.this_app') }) }} </h1>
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
              <ul class="mt-1 space-y-0.5">
                <li
                  v-for="item in group.items"
                  :key="item"
                  class="text-sm text-muted"
                >
                  • {{ item }}
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <!-- Actions -->
      <UAlert v-if="error" role="alert" class="mb-4" color="error" variant="soft" :description="error" />

      <PlatformButton id="oauth-consent-agree" size="lg" block :loading="accepting" :disabled="denying || switchingAccount" @click="accept"> {{ $t('cms.agree') }} </PlatformButton>

      <PlatformButton id="oauth-consent-cancel" variant="ghost" size="sm" block class="mt-3" :loading="denying" :disabled="accepting || switchingAccount" @click="deny"> {{ $t('cms.cancel') }} </PlatformButton>

      <!-- Legal footnotes -->
      <div class="mt-6 space-y-2">
        <p class="text-xs text-dimmed"> <i18n-t keypath="cms.you_can_remove_this_access_at_any_time_in_your_content_1" scope="global"><template #content_1><NuxtLink href="/dashboard/account/profile" class="underline underline-offset-2 hover:text-default transition-colors">{{ $t('cms.account_settings_487f83') }}</NuxtLink></template></i18n-t> </p>
        <p class="text-xs text-dimmed"> <i18n-t keypath="cms.to_learn_more_about_how_value_1_collects_uses_shares_and_protects" scope="global"><template #value_1>{{ clientName || $t('cms.this_app_d2c823') }}</template><template #content_1><span class="font-medium">{{ $t('cms.value_1_privacy_policy', { value_1: clientName ? `${clientName}'s` : $t('cms.the_app_s') }) }}</span></template></i18n-t> </p>
      </div>

  </div>
</template>

<script setup lang="ts">
import { $fetch } from 'ofetch'
import type { PlatformIconName } from '~/components/platform/PlatformIcon.vue'
import { authClient } from '~/lib/auth-client'
import { fetchOAuthClientPrelogin, oauthContinuationDestination } from '~/shared/auth/oauth-login'
const { t } = useI18n()


definePageMeta({ layout: 'access', auth: false })

useSeoMeta({ robots: 'noindex, nofollow' })

const route = useRoute()

// ── Client metadata ───────────────────────────────────────────────────────────
const clientName = ref<string | null>(null)
const session = authClient.useSession()
const currentUser = computed(() => session.value.data?.user ?? null)

onMounted(async () => {
  const client = await fetchOAuthClientPrelogin(route.query.client_id, window.location.search.slice(1))
  clientName.value = client?.clientName ?? null
})

// ── Permission groups ─────────────────────────────────────────────────────────
const requestedScopes = computed(() => {
  const raw = route.query.scope
  if (!raw || typeof raw !== 'string') return ['openid', 'tenant']
  return raw.split(' ').filter(Boolean)
})

const permissionGroups = computed(() => {
  const scopes = new Set(requestedScopes.value)
  const groups: Array<{ icon: PlatformIconName, title: string, items: string[] }> = []

  if (scopes.has('openid')) {
    groups.push({
      icon: 'fingerprint',
      get title() { return t('cms.verify_your_identity') },
      items: ['Confirm you are who you say you are'],
    })
  }

  if (scopes.has('tenant')) {
    groups.push({
      icon: 'layout-dashboard',
      get title() { return t('cms.access_your_blawby_workspace') },
      items: [
        'Read and edit your website, products, prices, articles, translations, and location settings',
        'Save attachments as public media and publish to your website or connected Facebook and Instagram accounts',
        'Read customer inquiries, reservations, booking details, names, contact information, and messages',
        'Create and manage bookings, cancel reservations, and email guests about confirmations, cancellations, and proposed changes',
        'Read payment reports, transactions, balances, payout history, and usage invoices; payment collection and refunds require the dashboard',
        'Read reviews and manage authored Q&A, team schedules, calendar availability, and saved workspace selections',
      ],
    })
  }

  if (scopes.has('offline_access')) {
    groups.push({
      icon: 'key',
      get title() { return t('cms.keep_this_connection_active') },
      items: ['Continue accessing these permissions when you are not signed in, until you revoke access'],
    })
  }

  const known = new Set(['openid', 'tenant', 'offline_access'])
  const unknown = [...scopes].filter(s => !known.has(s))
  if (unknown.length) {
    groups.push({
      icon: 'key',
      get title() { return t('cms.additional_permissions') },
      items: unknown,
    })
  }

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
      error.value = signOutError.message || t('cms.could_not_sign_out_please_try_again')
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
    // Better Auth answers invalid_signature for a request it no longer accepts, expired or altered; only the app can start a new one.
    // Its other answers are protocol codes, never shown as they are.
    if (getErrorMessage(cause, '') !== 'invalid_signature') {
      error.value = t('cms.something_went_wrong_please_try_again')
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
