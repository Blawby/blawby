<template>
  <NuxtLayout :name="site.layout">
  <section class="tenant-container mx-auto max-w-xl py-20">
    <h1 class="tenant-display text-3xl font-semibold">Confirm your subscription</h1>
    <p v-if="confirmed" role="status" class="mt-5">{{ globallyUnsubscribed ? 'Your newsletter preference is saved. You previously unsubscribed from all marketing emails, so newsletters remain paused for your email address.' : 'Your subscription is confirmed. You can unsubscribe from any newsletter email.' }}</p>
    <template v-else>
      <p class="mt-5">Confirm that you want to receive this business’s newsletter.</p>
      <p v-if="error" role="alert" class="mt-5 text-error">{{ error }}</p>
      <button class="mt-6 rounded-lg bg-primary px-5 py-3 text-inverted" :disabled="sending" @click="confirm">Confirm subscription</button>
    </template>
  </section>
  </NuxtLayout>
</template>
<script setup lang="ts">
import { getErrorMessage } from '~/utils/errors'
import { publicApiMutation, isRecord } from '~/utils/api-clients'
const route = useRoute()
definePageMeta({ layout: false })
const { site } = useTenantOrganization().organization
const sending = ref(false)
const confirmed = ref(false)
const globallyUnsubscribed = ref(false)
const error = ref<string | null>(null)
async function confirm() {
  sending.value = true
  error.value = null
  try {
    const result = await publicApiMutation('/api/public/newsletter/confirm', { method: 'POST', body: { token: route.query.token }, validate: (value): value is { confirmed: true; globally_unsubscribed: boolean } => isRecord(value) && value.confirmed === true && typeof value.globally_unsubscribed === 'boolean' })
    confirmed.value = result.confirmed
    globallyUnsubscribed.value = result.globally_unsubscribed
  } catch (cause) {
    error.value = getErrorMessage(cause, 'Your subscription could not be confirmed.')
  } finally {
    sending.value = false
  }
}
</script>
