<template>
  <!-- Nuxt UI's form checks a field once the person leaves it and every field on submit, so an untouched field never loads marked invalid. -->
  <UForm :state="state" :validate="validate" method="post" class="space-y-3" @submit="submit">
    <UFormField :label="$t('cms.email')" name="email" size="lg">
      <UInput v-model="state.email" type="email" :placeholder="$t('cms.you_example_com')" :disabled="loading" autocomplete="email" size="lg" class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.password')" name="password" size="lg">
      <UInput v-model="state.password" type="password" placeholder="••••••••" :disabled="loading" autocomplete="new-password" size="lg" class="w-full" />
    </UFormField>
    <UButton type="submit" size="lg" block :loading="loading">{{ $t('cms.create_account') }}</UButton>
    <UAlert v-if="error" color="error" variant="soft" :description="error" />
  </UForm>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { validatePassword } from '~/utils/password-validation'
import { isEmailAddress } from '~/shared/email-address'
import type { FormError } from '@nuxt/ui'
const { t, locale } = useI18n()


const props = withDefaults(defineProps<{ callbackUrl: string; initialEmail?: string }>(), { initialEmail: '' })
const emit = defineEmits<{ success: [email: string] }>()
const state = reactive({ email: props.initialEmail, password: '' })
const { loading, error, run } = useAuthOperation()

function validate({ email, password }: typeof state): FormError[] {
  const emailError = isEmailAddress(email.trim()) ? '' : t('cms.please_enter_a_valid_email_address')
  const passwordError = validatePassword(password, t, locale.value)
  return [...emailError ? [{ name: 'email', message: emailError }] : [], ...passwordError ? [{ name: 'password', message: passwordError }] : []]
}

async function submit() {
  const normalizedEmail = state.email.trim()
  const result = await run(() => authClient.signUp.email({ email: normalizedEmail, password: state.password, name: normalizedEmail.split('@')[0]!, callbackURL: props.callbackUrl }), 'Sign up failed. Please try again.') as { error?: { message?: string } & Record<string, unknown> } | null
  if (result?.error) error.value = result.error.message || t('cms.sign_up_failed_please_try_again')
  else if (result) emit('success', normalizedEmail)
}
</script>
