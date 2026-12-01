<template>
  <section class="tenant-container py-12" :aria-labelledby="headingId">
    <form class="mx-auto grid max-w-xl gap-4" @submit.prevent="subscribe">
      <h2 :id="headingId" class="tenant-display text-3xl font-semibold">{{ block.data.title }}</h2>
      <p v-if="block.data.description" class="text-muted">{{ block.data.description }}</p>
      <p v-if="submitted" role="status">{{ block.data.confirmation }}</p>
      <template v-else>
        <label :for="emailId">Email</label>
        <input :id="emailId" v-model="email" type="email" name="email" autocomplete="email" required class="rounded-lg border border-default bg-default px-4 py-3" :disabled="sending">
        <label class="flex items-start gap-3 text-sm text-muted">
          <input v-model="consent" type="checkbox" required class="mt-1" :disabled="sending">
          <span>{{ block.data.consent }}</span>
        </label>
        <p v-if="error" role="alert" class="text-error">{{ error }}</p>
        <button type="submit" class="rounded-lg bg-primary px-5 py-3 font-semibold text-inverted" :disabled="sending || !consent">{{ block.data.label }}</button>
      </template>
    </form>
  </section>
</template>

<script setup lang="ts">
import { getErrorMessage } from '~/utils/errors'
import { publicApiMutation, isRecord } from '~/utils/api-clients'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'

const props = defineProps<{ block: TenantPageBlock }>()
const headingId = useId()
const emailId = useId()
const email = ref('')
const consent = ref(false)
const sending = ref(false)
const submitted = ref(false)
const error = ref<string | null>(null)
async function subscribe() {
  sending.value = true
  error.value = null
  try {
    await publicApiMutation('/api/public/newsletter', { method: 'POST', body: { email: email.value, consent: consent.value, block_id: props.block.id }, validate: (value): value is { confirmation_required: true } => isRecord(value) && value.confirmation_required === true })
    submitted.value = true
  } catch (cause) {
    error.value = getErrorMessage(cause, 'Your confirmation email could not be sent.')
  } finally {
    sending.value = false
  }
}
</script>
