<template>
  <div>
    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ $t('cms.reset_your_password') }}</h1>
    <p class="mt-2 text-sm text-muted">{{ $t('cms.enter_the_email_you_use_for_blawby_and_we_ll_send_you') }}</p>

    <UAlert v-if="notice" color="success" variant="soft" :description="notice" class="mt-4" />
    <UAlert v-if="error" color="error" variant="soft" :description="error" class="mt-4" />

    <form class="mt-6 space-y-4" @submit.prevent="handleSubmit">
      <UFormField :label="$t('cms.email')" name="email" size="lg">
        <UInput v-model="email" type="email" :placeholder="$t('cms.you_example_com')" :disabled="loading" autocomplete="email" size="lg" class="w-full" />
      </UFormField>
      <UButton type="submit" size="lg" block :loading="loading"> {{ $t('cms.send_reset_link') }} </UButton>
      <p class="text-sm">
        <NuxtLink to="/login" class="text-primary font-medium hover:underline no-underline">{{ $t('cms.back_to_sign_in') }}</NuxtLink>
      </p>
    </form>
  </div>
</template>

<script setup>
definePageMeta({ layout: 'access', auth: false })

import { authClient } from '~/lib/auth-client'
const { t } = useI18n()


useSocialMetadata({
  schema: false,
  path: '/forgot-password',
  get title() { return t('cms.reset_your_password') },
  get description() { return t('cms.request_a_password_reset_link_for_your_blawby_account') },
  discoverability: 'private',
})

const loading = ref(false)
const email = ref('')
const error = ref(null)
const notice = ref(null)

const handleSubmit = async () => {
  const normalizedEmail = email.value.trim()
  if (!normalizedEmail) {
    error.value = t('cms.enter_your_email_address_to_continue')
    return
  }

  loading.value = true
  error.value = null
  notice.value = null

  try {
    const result = await authClient.requestPasswordReset({
      email: normalizedEmail,
      redirectTo: `${window.location.origin}/reset-password`,
    })

    if (result?.error) {
      error.value = result.error.message ?? t('cms.could_not_send_reset_email')
      return
    }

    notice.value = `If ${normalizedEmail} is registered, a reset link is on the way.`
  } catch (err) {
    error.value = err?.message ?? t('cms.could_not_send_reset_email')
  } finally {
    loading.value = false
  }
}
</script>
