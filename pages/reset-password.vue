<template>
  <div>
    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ $t('cms.choose_a_new_password') }}</h1>
    <p class="mt-2 text-sm text-muted">{{ $t('cms.use_a_strong_password_you_haven_t_used_elsewhere') }}</p>

    <UAlert v-if="notice" color="success" variant="soft" :description="notice" class="mt-4" />
    <UAlert v-if="error" color="error" variant="soft" :description="error" class="mt-4" />

    <UAlert v-if="!token" color="neutral" variant="soft" class="mt-6" :description="$t('cms.this_reset_link_is_missing_a_token_or_has_already_been_used')">
      <template #actions>
        <UButton to="/forgot-password" size="sm">{{ $t('cms.request_new_reset_link') }}</UButton>
      </template>
    </UAlert>

    <form v-else method="post" class="mt-6 space-y-4" @submit.prevent="handleSubmit">
      <UFormField :label="$t('cms.new_password')" name="password" :error="passwordError" size="lg">
        <UInput v-model="password" type="password" placeholder="••••••••" :disabled="loading" autocomplete="new-password" size="lg" class="w-full" />
      </UFormField>
      <UButton type="submit" size="lg" block :loading="loading"> {{ $t('cms.save_new_password') }} </UButton>
      <p class="text-sm">
        <NuxtLink to="/login" class="text-primary font-medium hover:underline no-underline">{{ $t('cms.back_to_sign_in') }}</NuxtLink>
      </p>
    </form>
  </div>
</template>

<script setup>
definePageMeta({ layout: 'access', auth: false })

import { authClient } from '~/lib/auth-client'
import { validatePassword } from '~/utils/password-validation'
const { t, locale } = useI18n()


useSocialMetadata({
  schema: false,
  path: '/reset-password',
  get title() { return t('cms.choose_a_new_password') },
  get description() { return t('cms.set_a_new_password_for_your_blawby_account') },
  discoverability: 'private',
})

const route = useRoute()
const router = useRouter()
const token = computed(() => typeof route.query.token === 'string' ? route.query.token : '')
const loading = ref(false)
const password = ref('')
const passwordError = ref('')
const error = ref(null)
const notice = ref(null)

const handleSubmit = async () => {
  if (!token.value) {
    error.value = t('cms.this_reset_link_is_invalid_request_a_new_one_and_try_again')
    return
  }

  passwordError.value = validatePassword(password.value, t, locale.value)
  if (passwordError.value) {
    error.value = t('cms.please_correct_the_highlighted_field')
    return
  }

  loading.value = true
  error.value = null
  notice.value = null

  try {
    const result = await authClient.resetPassword({
      newPassword: password.value,
      token: token.value,
    })

    if (result?.error) {
      error.value = result.error.message ?? t('cms.could_not_reset_password')
      return
    }

    notice.value = 'Your password was updated. Redirecting to sign in...'
    await router.push('/login?reset=success')
  } catch (err) {
    error.value = err?.message ?? t('cms.could_not_reset_password')
  } finally {
    loading.value = false
  }
}
</script>
