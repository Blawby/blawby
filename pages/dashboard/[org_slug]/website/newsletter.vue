<template>
  <DashboardIndexPanel id="newsletter" :title="$t('cms.newsletter')">
    <UAlert v-if="loadError || error" color="error" variant="soft" :description="error ?? getErrorMessage(loadError, $t('cms.the_newsletter_could_not_be_loaded'))" />
    <p v-if="pending" role="status" class="text-sm text-muted">{{ $t('cms.loading_newsletter_contacts_and_sending_domain') }}</p>
    <template v-if="data">
      <template v-if="data.contacts !== null">
        <p class="text-3xl font-semibold">{{ $t('cms.value_1_newsletter_contacts', { value_1: data.contacts }) }}</p>
        <p class="mt-2 text-sm text-muted">{{ $t('cms.includes_contacts_who_unsubscribed') }}</p>
      </template>
      <p v-if="!data.can_configure" class="mt-6 text-sm text-muted">{{ $t('cms.ask_the_business_owner_to_configure_the_newsletter_sending_domain') }}</p>
      <form v-else class="mt-8 grid gap-4" @submit.prevent="save">
        <UFormField :label="$t('cms.sender_email')" required><UInput v-model="fromEmail" type="email" required class="w-full" :placeholder="$t('cms.news_yourbusiness_com')" /></UFormField>
        <p class="text-sm text-muted">{{ $t('cms.verify_your_business_s_own_sending_domain_before_collecting_contacts_or_sending') }}</p>
        <UButton type="submit" :loading="saving" :label="$t('cms.save_sending_domain')" />
      </form>
      <template v-if="data.domain">
        <p class="mt-8 font-semibold">{{ data.domain.name }} · {{ data.domain.status }}</p>
        <div class="mt-4 overflow-x-auto"><table class="w-full text-left text-sm"><thead><tr><th>{{ $t('cms.type') }}</th><th>{{ $t('cms.name') }}</th><th>{{ $t('cms.value') }}</th><th>{{ $t('cms.priority') }}</th><th>{{ $t('cms.ttl') }}</th><th>{{ $t('cms.status') }}</th></tr></thead><tbody>
          <tr v-for="record in data.domain.records" :key="`${record.type}:${record.name}:${record.value}`"><td class="py-3 pr-3">{{ record.type }}</td><td class="pr-3">{{ record.name }}</td><td class="break-all pr-3">{{ record.value }}</td><td class="pr-3">{{ 'priority' in record ? record.priority ?? '—' : '—' }}</td><td class="pr-3">{{ record.ttl }}</td><td>{{ record.status }}</td></tr>
        </tbody></table></div>
        <UButton v-if="data.can_configure" class="mt-5" :label="data.domain.status === 'verified' && !data.settings?.topic_id ? $t('cms.finish_newsletter_setup') : $t('cms.check_domain_verification')" :loading="saving" @click="verify" />
      </template>
    </template>
  </DashboardIndexPanel>
</template>
<script setup lang="ts">
import { getErrorMessage } from '~/utils/errors'
import { newsletterScreenSchema, newsletterSettingsSchema, type NewsletterScreen, type NewsletterSettings } from '~/shared/newsletter'
import { isRecord } from '~/utils/api-clients'
import { websiteSettingsKey } from '~/composables/useTenantPageDraft'
const { t } = useI18n()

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
    await refreshNuxtData(websiteSettingsKey(String(route.params.org_slug)))
  }
  catch (cause) { error.value = getErrorMessage(cause, t('cms.newsletter_settings_could_not_be_saved')) }
  finally { saving.value = false }
}
async function save() { await write({ action: 'configure', from_email: fromEmail.value, revision: data.value?.settings?.revision ?? null }) }
async function verify() { if (data.value?.settings) await write({ action: 'verify', revision: data.value.settings.revision }) }
</script>
