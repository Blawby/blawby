<template>
  <DashboardIndexPanel id="newsletter" title="Newsletter">
    <UAlert v-if="loadError || error" color="error" variant="soft" :description="error ?? getErrorMessage(loadError, 'The newsletter could not be loaded.')" />
    <p v-if="pending" role="status" class="text-sm text-muted">Loading newsletter contacts and sending domain…</p>
    <template v-if="data">
      <template v-if="data.contacts !== null">
        <p class="text-3xl font-semibold">{{ data.contacts }} newsletter contacts</p>
        <p class="mt-2 text-sm text-muted">Includes contacts who unsubscribed.</p>
      </template>
      <p v-if="!data.enabled" class="mt-6">Newsletters require the Business plan.</p>
      <template v-else>
        <p v-if="!data.platform" class="mt-6">{{ NEWSLETTER_PRICING }}. {{ NEWSLETTER_BILLING }}</p>
        <p v-if="!data.can_configure" class="mt-6 text-sm text-muted">Ask the business owner to configure the newsletter sending domain.</p>
        <form v-else class="mt-8 grid gap-4" @submit.prevent="save">
          <UFormField label="Sender email" required><UInput v-model="fromEmail" type="email" required class="w-full" placeholder="news@yourbusiness.com" /></UFormField>
          <p class="text-sm text-muted">Verify your business’s own sending domain before collecting contacts or sending articles.</p>
          <UButton type="submit" :loading="saving" label="Save sending domain" />
        </form>
        <template v-if="data.domain">
          <p class="mt-8 font-semibold">{{ data.domain.name }} · {{ data.domain.status }}</p>
          <div class="mt-4 overflow-x-auto"><table class="w-full text-left text-sm"><thead><tr><th>Type</th><th>Name</th><th>Value</th><th>Priority</th><th>TTL</th><th>Status</th></tr></thead><tbody>
            <tr v-for="record in data.domain.records" :key="`${record.type}:${record.name}:${record.value}`"><td class="py-3 pr-3">{{ record.type }}</td><td class="pr-3">{{ record.name }}</td><td class="break-all pr-3">{{ record.value }}</td><td class="pr-3">{{ 'priority' in record ? record.priority ?? '—' : '—' }}</td><td class="pr-3">{{ record.ttl }}</td><td>{{ record.status }}</td></tr>
          </tbody></table></div>
          <UButton v-if="data.can_configure" class="mt-5" :label="data.domain.status === 'verified' && !data.settings?.topic_id ? 'Finish newsletter setup' : 'Check domain verification'" :loading="saving" @click="verify" />
        </template>
      </template>
    </template>
  </DashboardIndexPanel>
</template>
<script setup lang="ts">
import { getErrorMessage } from '~/utils/errors'
import { NEWSLETTER_PRICING, NEWSLETTER_BILLING } from '~/shared/billing-model'
import { newsletterScreenSchema, newsletterSettingsSchema, type NewsletterScreen, type NewsletterSettings } from '~/shared/newsletter'
import { isRecord } from '~/utils/api-clients'
definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const api = useDashboardApi()
const { data, error: loadError, pending, refresh } = await useAsyncData(`newsletter:${route.params.org_slug}`, () => api<NewsletterScreen>('/api/dashboard/newsletter', { validate: (value): value is NewsletterScreen => newsletterScreenSchema.safeParse(value).success }))
const fromEmail = ref(data.value?.settings?.from_email ?? '')
const saving = ref(false)
const error = ref<string | null>(null)
async function write(input: { action: 'configure'; from_email: string; revision: string | null } | { action: 'verify'; revision: string }) {
  saving.value = true
  error.value = null
  try {
    if (input.action === 'configure') await api('/api/dashboard/newsletter', { method: 'POST', body: input, validate: (value): value is { settings: NewsletterSettings } => isRecord(value) && newsletterSettingsSchema.safeParse(value.settings).success })
    else await api('/api/dashboard/newsletter', { method: 'POST', body: input, validate: (value): value is { verification_requested: true } => isRecord(value) && value.verification_requested === true })
    await refresh()
  }
  catch (cause) { error.value = getErrorMessage(cause, 'Newsletter settings could not be saved.') }
  finally { saving.value = false }
}
async function save() { await write({ action: 'configure', from_email: fromEmail.value, revision: data.value?.settings?.revision ?? null }) }
async function verify() { if (data.value?.settings) await write({ action: 'verify', revision: data.value.settings.revision }) }
</script>
