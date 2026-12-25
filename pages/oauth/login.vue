<template>
  <div>
    <AuthOAuthClientPairing :client-name="clientName" :client-icon="clientIcon" />

    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">
      {{ existingSession ? $t('cms.connect_your_account') : $t('cms.sign_in_to_connect') }}
    </h1>
    <p class="mt-1 text-sm text-muted">
      <i18n-t v-if="clientName" keypath="cms.content_1_is_requesting_access_to_blawby" scope="global"><template #content_1><span class="font-semibold text-default">{{ clientName }}</span></template></i18n-t>
      <template v-else>{{ $t('cms.sign_in_to_grant_access_to_an_external_application') }}</template>
    </p>

    <!-- Above the branch: continueWithSession and switchAccount both fail
         while the signed-in branch is showing, and an alert inside the
         signed-out branch would never render those. -->
    <UAlert v-if="notice" color="success" variant="soft" :description="notice" class="mt-4" />
    <UAlert v-if="error" color="error" variant="soft" :description="error" class="mt-4" />

    <!-- Already signed in — confirm account or switch -->
    <div v-if="existingSession" class="mt-6 space-y-4">
      <div class="flex items-center gap-3 rounded-lg border border-default bg-elevated px-4 py-3">
        <div class="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-default">
          {{ accountInitial }}
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold text-default truncate">{{ existingSession.name || $t('cms.your_account') }}</p>
          <p class="text-xs text-muted truncate">{{ existingSession.email }}</p>
        </div>
        <PlatformIcon name="circle-check" class="size-4 text-success shrink-0" />
      </div>

      <UButton block size="lg" :loading="loading" :disabled="switching" @click="continueWithSession"> {{ $t('cms.continue_as_value_1', { value_1: existingSession.name?.split(' ')[0] || $t('cms.this_account') }) }}
      </UButton>

      <USeparator :label="$t('cms.or')" />

      <UButton color="neutral" variant="ghost" size="sm" block :loading="switching" :disabled="loading" @click="switchAccount"> {{ $t('cms.sign_in_with_a_different_account') }} </UButton>
    </div>

    <!-- No session / switch mode — show sign-in options -->
    <AuthSignInOptions
      v-else
      class="mt-6"
      :callback-url="oauthAuthorizeUrl"
      :provider-loading="loading || authLoading"
      :verification-email="verificationEmail"
      :resending="resendingVerification"
      @google="handleGoogleSignIn"
      @apple="signInWithApple()"
      @verification-required="showVerification"
      @resend="resendVerification"
    />
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { fetchOAuthClientPrelogin, isLapsedOAuthRequest, oauthContinuationDestination } from '~/shared/auth/oauth-login'
const { t } = useI18n()


definePageMeta({ layout: 'access', auth: false })

useSeoMeta({ robots: 'noindex, nofollow' })

const route = useRoute()
const oauthPrompt = computed(() =>
  typeof route.query.prompt === 'string' ? route.query.prompt : ''
)
const isSelectAccountFlow = computed(() =>
  oauthPrompt.value.split(' ').includes('select_account')
)
const oauthAuthorizeUrl = computed(() => `/api/auth/oauth2/authorize${route.fullPath.slice(route.path.length)}`)

// ── Client metadata ───────────────────────────────────────────────────────────
const clientName = ref<string | null>(null)
const clientIcon = ref<string | null>(null)
const session = authClient.useSession()
// Read live: the session resolves after mount, and signing out to switch
// account clears it in the same store.
const existingSession = computed(() => session.value.data?.user ?? null)

onMounted(async () => {
  // The banner names the app requesting access; with no client to look up the
  // generic copy stands. A request that lapsed says how to start again.
  try {
    const client = await fetchOAuthClientPrelogin(route.query.client_id, window.location.search.slice(1))
    clientName.value = client?.clientName ?? null
    clientIcon.value = client?.logoUri ?? null
  } catch (cause) {
    error.value = isLapsedOAuthRequest(cause) ? t('cms.oauth_consent_restart_from_original_app') : t('cms.something_went_wrong_please_try_again')
  }
})

// ── Existing session state ────────────────────────────────────────────────────
const loading = ref(false)
const switching = ref(false)
const accountInitial = computed(() =>
  (existingSession.value?.name || existingSession.value?.email || '?').charAt(0).toUpperCase()
)

/**
 * User confirms they want to proceed with their current account.
 * Route back through the authorize endpoint so Better Auth can re-run the
 * prompt/consent checks with the now-active session and handle prompt=consent
 * correctly.
 */
async function continueWithSession() {
  loading.value = true
  // A document stays interactive between assigning location.href and unload.
  // Releasing the buttons there lets switchAccount sign the user out while the
  // authorization request is still in flight, and the flow continues without
  // the session it was authorizing. Only a failure gets them back.
  let redirecting = false
  try {
    if (isSelectAccountFlow.value) {
      const { data, error: continueError } = await authClient.oauth2.continue({ selected: true })
      if (continueError) {
        error.value = continueError.message || t('cms.could_not_continue_authorization')
        return
      }
      const destination = oauthContinuationDestination(data)
      redirecting = true
      window.location.href = destination || `/api/auth/oauth2/authorize${window.location.search}`
      return
    }

    redirecting = true
    window.location.href = `/api/auth/oauth2/authorize${window.location.search}`
  } catch (cause) {
    // A thrown continuation used to leave `loading` set forever. That only
    // greyed out this button before; now it also holds the switch-account
    // button down, so the page offers nothing at all until a reload.
    redirecting = false
    error.value = getErrorMessage(cause, t('cms.could_not_continue_authorization'))
  } finally {
    if (!redirecting) loading.value = false
  }
}

/**
 * User wants to sign in as a different account — sign out silently and show
 * the sign-in form.
 */
async function switchAccount() {
  error.value = null
  // Signing out is a network round trip, and until it returns this button was
  // unchanged and still clickable: no progress to see, and every extra click
  // another concurrent signOut against the same session.
  switching.value = true
  try {
    // Better Auth resolves with { error } rather than throwing — a 500 from
    // the sign-out endpoint comes back as a value. Catching only throws meant
    // a failed sign-out still cleared the session and offered the sign-in
    // form while the server session was very much alive.
    const { error: signOutError } = await authClient.signOut()
    if (signOutError) {
      error.value = signOutError.message || t('cms.could_not_sign_out_please_try_again')
      return
    }
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.could_not_sign_out_please_try_again'))
    return
  } finally {
    switching.value = false
  }
}

// ── Sign-in options (no existing session) ────────────────────────────────────
const error = ref<string | null>(null)

const { loading: authLoading, error: authError, signInWithGoogle, signInWithApple } = useAuthOperation()
watch(authError, value => { error.value = value })
async function handleGoogleSignIn() {
  await signInWithGoogle()
}

// ── Email verification recovery (mirrors pages/login.vue) ───────────────────
const verificationEmail = ref('')
const resendingVerification = ref(false)
const notice = ref<string | null>(null)

function showVerification(email: string) {
  verificationEmail.value = email
  notice.value = null
}

async function resendVerification() {
  if (!verificationEmail.value || resendingVerification.value) return
  resendingVerification.value = true
  error.value = null
  notice.value = null
  try {
    const result = await authClient.sendVerificationEmail({
      email: verificationEmail.value,
      callbackURL: oauthAuthorizeUrl.value,
    })
    if (result?.error) error.value = result.error.message || t('cms.could_not_resend_verification_email')
    else notice.value = t('cms.verification_email_sent_to_value_1', { value_1: verificationEmail.value })
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.could_not_resend_verification_email'))
  } finally {
    resendingVerification.value = false
  }
}
</script>
