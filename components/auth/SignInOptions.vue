<template>
  <!-- One sign-in block for /login and /oauth/login: providers, email, the policy notice and email verification. -->
  <div class="space-y-3">
    <template v-if="!emailOnly">
      <AuthGoogleButton :label="$t('cms.sign_in_with_google')" :loading="providerLoading" :last-used="lastUsed === 'google'" @activate="emit('google')" />
      <AuthAppleButton :label="$t('cms.sign_in_with_apple')" :loading="providerLoading" :last-used="lastUsed === 'apple'" @activate="emit('apple')" />
      <USeparator :label="$t('cms.or')" />
    </template>
    <AuthEmailSignInForm :key="initialEmail" :callback-url="callbackUrl" :initial-email="initialEmail" :last-used="lastUsed === 'email'" @verification-required="email => emit('verificationRequired', email)" />
    <TermsNotice scope="platform" />

    <UAlert v-if="verificationEmail" color="neutral" variant="soft" :description="$t('cms.verify_your_email_before_signing_in')">
      <template #actions>
        <UButton variant="outline" :loading="resending" @click="emit('resend')">{{ $t('cms.resend_verification') }}</UButton>
      </template>
    </UAlert>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  callbackUrl: string
  initialEmail?: string
  emailOnly?: boolean
  /** Better Auth's lastLoginMethod: a method name only, never an identity. */
  lastUsed?: string | null
  providerLoading: boolean
  verificationEmail: string
  resending: boolean
}>(), { initialEmail: '', lastUsed: null })
const emit = defineEmits<{ google: []; apple: []; verificationRequired: [email: string]; resend: [] }>()
</script>
