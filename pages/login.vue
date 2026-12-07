<template>
  <div>
    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ $t('cms.sign_in') }}</h1>

    <UAlert v-if="notice" color="success" variant="soft" :description="notice" class="mt-4" />
    <UAlert v-if="operationError" color="error" variant="soft" :description="operationError" class="mt-4" />

    <div class="mt-6 space-y-3">
      <AuthGoogleButton :label="$t('cms.sign_in_with_google')" :loading="googleLoading" :last-used="lastUsedMethod === 'google'" @activate="signInWithGoogle(postLoginUrl)" />
      <AuthAppleButton :label="$t('cms.sign_in_with_apple')" :loading="googleLoading" :last-used="lastUsedMethod === 'apple'" @activate="signInWithApple(postLoginUrl)" />
      <USeparator :label="$t('cms.or')" />
      <AuthEmailSignInForm :key="queryEmail" :callback-url="postLoginUrl" :initial-email="queryEmail" :last-used="lastUsedMethod === 'email'" @verification-required="showVerification" />
      <TermsNotice scope="platform" />

      <UAlert v-if="verificationEmail" color="neutral" variant="soft" :description="$t('cms.verify_your_email_before_signing_in')">
        <template #actions>
          <UButton variant="outline" :loading="resending" @click="resendVerification">{{ $t('cms.resend_verification') }}</UButton>
        </template>
      </UAlert>
    </div>

    <p class="mt-6 text-center text-sm text-muted"><i18n-t keypath="cms.don_t_have_an_account_content_1" scope="global"><template #content_1><NuxtLink :to="signupUrl" class="font-semibold text-primary">{{ $t('cms.sign_up') }}</NuxtLink></template></i18n-t></p>
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { buildPostLoginUrl, validatedInternalPath } from '~/shared/auth/return-target'
const { t } = useI18n()


definePageMeta({ layout: 'access', auth: false })
// A page about the business: its image is the organization's.
const { site, social_image: organizationSocialImage } = useTenantOrganization().organization
const isPlatform = site.slug === 'platform'
useSocialMetadata({
  schema: false,
  path: '/login',
  socialImage: organizationSocialImage,
  get title() { return t('cms.sign_in') },
  get description() { return t('cms.sign_in_to_your_blawby_account_to_manage_your_site_bookings_and') },
  discoverability: isPlatform ? 'listed' : 'private',
})

const route = useRoute()
const queryEmail = typeof route.query.email === 'string' ? route.query.email : ''
const redirect = computed(() => validatedInternalPath(route.query.redirect))
const postLoginUrl = computed(() => buildPostLoginUrl({ redirect: redirect.value }))
const signupUrl = computed(() => redirect.value ? { path: '/signup', query: { redirect: redirect.value } } : '/signup')
// Which button they pressed last, from Better Auth's lastLoginMethod plugin.
// It is a method name only — never an identity — so nothing here remembers who
// the previous person was. Client-only: the cookie is not read during SSR.
const lastUsedMethod = ref<string | null>(null)
onMounted(() => { lastUsedMethod.value = authClient.getLastUsedLoginMethod() })

const verificationEmail = ref('')
const resending = ref(false)
const notice = ref<string | null>(null)
const operationError = ref<string | null>(null)
const { loading: googleLoading, error: googleError, signInWithGoogle, signInWithApple } = useAuthOperation()
watch(googleError, value => { operationError.value = value })

// Better Auth returns a link it refused to the same callback with `error` added.
if (route.query.verified === '1' && route.query.error) operationError.value = t('cms.this_verification_link_has_expired_or_was_already_used_sign_in_to')
else if (route.query.verified === '1') notice.value = 'Your email is verified. You can sign in now.'
else if (route.query.reset === 'success') notice.value = 'Your password was updated. Sign in with your new password.'

// Use Better Auth in the current Worker request during SSR. A dashboard deep
// link can reach this page before the browser has its own session.
const session = await readSession()

async function readSession() {
  if (import.meta.server) {
    const event = useRequestEvent()
    if (!event) throw new Error(t('cms.sign_in_requires_the_current_request'))
    const [{ getAuthSession }, { cloudflareEnv }] = await Promise.all([
      import('~/server/utils/auth'),
      import('~/server/utils/api-response'),
    ])
    return await getAuthSession(event, cloudflareEnv(event))
  }
  return await applicationFetch<typeof authClient.$Infer.Session | null>('/api/auth/get-session', {
    validate: (value): value is typeof authClient.$Infer.Session | null => value === null || typeof value === 'object',
  })
}
// Keep an anonymous session while signing in so Better Auth can link its purchases.
const isAuthenticated = computed(() => Boolean(session?.user?.id && !session.user.isAnonymous))
if (isAuthenticated.value) await navigateTo(postLoginUrl.value, { external: true, redirectCode: 302 })

function showVerification(email: string) {
  verificationEmail.value = email
}

function verificationCallback() {
  const url = new URL('/login', window.location.origin)
  url.searchParams.set('verified', '1')
  if (redirect.value) url.searchParams.set('redirect', redirect.value)
  return url.toString()
}

async function resendVerification() {
  if (!verificationEmail.value || resending.value) return
  resending.value = true
  operationError.value = null
  try {
    const result = await authClient.sendVerificationEmail({ email: verificationEmail.value, callbackURL: verificationCallback() })
    if (result?.error) operationError.value = result.error.message || t('cms.could_not_resend_verification_email')
    else notice.value = `If ${verificationEmail.value} is registered, a fresh verification email is on the way.`
  } catch (error) {
    operationError.value = error instanceof Error ? error.message : t('cms.could_not_resend_verification_email')
  } finally {
    resending.value = false
  }
}
</script>
