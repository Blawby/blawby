<template>
  <form method="post" class="space-y-3" data-email-sign-in @submit.prevent="submit">
    <UFormField :label="$t('cms.email')" name="login-email" size="lg" :error="missing.email && !email ? $t('cms.enter_your_email') : undefined">
      <UInput v-model="email" type="email" :placeholder="$t('cms.you_example_com')" :disabled="loading" autocomplete="email" size="lg" class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.password')" name="login-password" size="lg" :error="missing.password && !password ? $t('cms.enter_your_password') : undefined">
      <UInput v-model="password" type="password" placeholder="••••••••" :disabled="loading" autocomplete="current-password" size="lg" class="w-full" />
    </UFormField>
    <UButton type="submit" size="lg" block :ui="{ base: 'justify-start' }" :disabled="!mounted" :loading="loading"> {{ $t('cms.sign_in_with_email') }} <UBadge v-if="lastUsed" color="neutral" variant="subtle" size="sm" class="ml-auto shrink-0">{{ $t('cms.last_used') }}</UBadge>
    </UButton>
    <p class="text-sm">
      <NuxtLink to="/forgot-password" class="text-primary font-medium hover:underline no-underline">{{ $t('cms.forgot_password') }}</NuxtLink>
    </p>
    <UAlert v-if="error" color="error" variant="soft" :description="error" />
  </form>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { requiresEmailVerification } from '~/shared/auth/email-sign-in'
const { t } = useI18n()


const props = withDefaults(defineProps<{ callbackUrl: string; initialEmail?: string; lastUsed?: boolean }>(), { initialEmail: '', lastUsed: false })
const emit = defineEmits<{ verificationRequired: [email: string] }>()
// What was typed or autofilled into the server-rendered form before it became interactive is kept, not cleared by hydration.
const typedBeforeHydration = (type: 'email' | 'password') => import.meta.client && useNuxtApp().isHydrating
  ? document.querySelector<HTMLInputElement>(`form[data-email-sign-in] input[type="${type}"]`)?.value ?? '' : ''
const email = ref(props.initialEmail || typedBeforeHydration('email'))
const password = ref(typedBeforeHydration('password'))
const { loading, error, run } = useAuthOperation()
const mounted = ref(false)
onMounted(() => { mounted.value = true })

const missing = reactive({ email: false, password: false })

async function submit() {
  const normalizedEmail = email.value.trim()
  Object.assign(missing, { email: !normalizedEmail, password: !password.value })
  if (missing.email || missing.password) { error.value = null; return }
  const result = await run(() => authClient.signIn.email({ email: normalizedEmail, password: password.value, callbackURL: props.callbackUrl }), 'Sign in failed. Please try again.') as { error?: { message?: string, code?: unknown } & Record<string, unknown> } | null
  if (result?.error) {
    error.value = result.error.code === 'INVALID_EMAIL_OR_PASSWORD' ? t('cms.wrong_email_or_password') : result.error.message || t('cms.sign_in_failed_please_try_again')
    if (requiresEmailVerification(result.error)) emit('verificationRequired', normalizedEmail)
  }
}
</script>
