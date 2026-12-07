<template>
  <div v-if="!isAuthenticated">
    <!-- Signing up by email used to push back to /login with a small alert, so
         the page looked unchanged and owners retried the form. Verification is
         its own step, so it gets its own screen. -->
    <div v-if="pendingEmail" class="text-center">
      <div class="mx-auto flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <UIcon name="i-lucide-mail-check" class="size-7" />
      </div>
      <h1 class="mt-5 text-2xl font-semibold tracking-tight text-highlighted">{{ $t('cms.check_your_email') }}</h1>
      <p class="mt-3 text-sm leading-relaxed text-muted"> <i18n-t keypath="cms.we_sent_a_verification_link_to_content_1_open_it_to_finish" scope="global"><template #content_1><span class="font-semibold text-default">{{ pendingEmail }}</span></template></i18n-t> </p>

      <UAlert v-if="resendNotice" color="success" variant="soft" :description="resendNotice" class="mt-5 text-left" />
      <UAlert v-if="resendError" color="error" variant="soft" :description="resendError" class="mt-5 text-left" />

      <div class="mt-7 space-y-3">
        <UButton color="neutral" variant="outline" size="lg" block :loading="resending" @click="resendVerification"> {{ $t('cms.resend_the_email') }} </UButton>
        <UButton block color="neutral" variant="ghost" size="sm" @click="useDifferentEmail"> {{ $t('cms.use_a_different_email_address') }} </UButton>
      </div>
      <p class="mt-6 text-sm text-muted"><i18n-t keypath="cms.already_verified_content_1" scope="global"><template #content_1><NuxtLink :to="loginUrl" class="font-semibold text-primary">{{ $t('cms.sign_in') }}</NuxtLink></template></i18n-t></p>
    </div>

    <div v-else>
    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ $t('cms.create_your_account') }}</h1>

    <UAlert v-if="error" color="error" variant="soft" :description="error" class="mt-4" />

    <div class="mt-6 space-y-3">
      <AuthGoogleButton :label="$t('cms.sign_up_with_google')" :loading="loading" @activate="signInWithGoogle(postLoginUrl)" />
      <AuthAppleButton :label="$t('cms.sign_up_with_apple')" :loading="loading" @activate="signInWithApple(postLoginUrl)" />
      <USeparator :label="$t('cms.or_use_email')" />
      <AuthEmailSignUpForm :callback-url="verificationCallback" :initial-email="queryEmail" @success="emailSignupComplete" />
      <TermsNotice scope="platform" />
    </div>
    <p class="mt-6 text-center text-sm text-muted"><i18n-t keypath="cms.already_have_an_account_content_1" scope="global"><template #content_1><NuxtLink :to="loginUrl" class="font-semibold text-primary">{{ $t('cms.sign_in') }}</NuxtLink></template></i18n-t></p>
    </div>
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
  path: '/signup',
  socialImage: organizationSocialImage,
  get title() { return t('cms.create_your_account') },
  get description() { return t('cms.create_a_free_blawby_account_run_your_business_from_your_favorite_ai') },
  discoverability: isPlatform ? 'listed' : 'private',
})

const route = useRoute()
const redirect = computed(() => validatedInternalPath(route.query.redirect))
const queryEmail = typeof route.query.email === 'string' ? route.query.email : ''
const postLoginUrl = computed(() => buildPostLoginUrl({ redirect: redirect.value }))
const loginUrl = computed(() => redirect.value ? { path: '/login', query: { redirect: redirect.value } } : '/login')
const requestUrl = useRequestURL()
const verificationCallback = computed(() => {
  const url = new URL('/login', requestUrl.origin)
  url.searchParams.set('verified', '1')
  if (redirect.value) url.searchParams.set('redirect', redirect.value)
  return url.toString()
})
const { loading, error, signInWithGoogle, signInWithApple } = useAuthOperation()
const pendingEmail = ref('')
const resending = ref(false)
const resendNotice = ref<string | null>(null)
const resendError = ref<string | null>(null)

// The session is read through applicationFetch, which forwards the visitor's
// cookie during SSR: Better Auth's client resolves an absolute base URL on the
// server, and useFetch does not forward cookies to one, so the server never saw
// the session and the redirect only ever happened after hydration.
const session = await applicationFetch<typeof authClient.$Infer.Session | null>('/api/auth/get-session', {
  validate: (value): value is typeof authClient.$Infer.Session | null => value === null || typeof value === 'object',
})
// Keep an anonymous session while signing up so Better Auth can link its purchases.
const isAuthenticated = computed(() => Boolean(session?.user?.id && !session.user.isAnonymous))
if (isAuthenticated.value) await navigateTo(postLoginUrl.value, { external: true, redirectCode: 302 })

async function emailSignupComplete(email: string) {
  pendingEmail.value = email
}

function useDifferentEmail() {
  pendingEmail.value = ''
  resendNotice.value = null
  resendError.value = null
}

async function resendVerification() {
  if (!pendingEmail.value || resending.value) return
  resending.value = true
  resendNotice.value = null
  resendError.value = null
  try {
    const result = await authClient.sendVerificationEmail({ email: pendingEmail.value, callbackURL: verificationCallback.value })
    if (result?.error) resendError.value = result.error.message || t('cms.could_not_resend_the_verification_email')
    else resendNotice.value = `If ${pendingEmail.value} is registered, another verification email is on the way.`
  } catch (resendFailure) {
    resendError.value = resendFailure instanceof Error ? resendFailure.message : t('cms.could_not_resend_the_verification_email')
  } finally {
    resending.value = false
  }
}
</script>
