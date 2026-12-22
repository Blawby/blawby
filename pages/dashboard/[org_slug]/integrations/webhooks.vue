<template>
  <DashboardLeafPanel
    id="integration-webhooks"
    icon="i-lucide-webhook"
    title="Reservation webhooks"
    lead="Send booking changes to an HTTPS endpoint."
    :saving="saving"
    :disabled="!url.trim() || Boolean(loadError)"
    :error="failure || (loadError ? getErrorMessage(loadError, 'Could not load webhook endpoints') : '')"
    footer
    save-label="Add endpoint"
    @save="add"
  >
    <DashboardContentLoading v-if="pending" label="Loading webhook endpoints" />
    <div v-else-if="!loadError" class="space-y-5">
      <ul v-if="data?.endpoints.length" class="divide-y divide-default">
        <li v-for="endpoint in data.endpoints" :key="endpoint.id" class="flex items-center justify-between gap-4 py-3">
          <span class="break-all">{{ endpoint.url }}</span>
          <UButton color="neutral" variant="link" :disabled="saving" :loading="removing === endpoint.id" @click="remove(endpoint.id)">
            Remove
          </UButton>
        </li>
      </ul>
      <UFormField label="HTTPS endpoint URL">
        <UInput v-model="url" type="url" class="w-full" :disabled="Boolean(removing)" />
      </UFormField>
      <UFormField v-if="signingSecret" label="Signing secret" help="Save this secret now. It is shown once.">
        <UInput :model-value="signingSecret" readonly class="w-full font-mono" />
      </UFormField>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { integrationsKey } from '../integrations.vue'

definePageMeta({ layout: 'dashboard', key: route => `webhooks:${route.params.org_slug}` })
useSeoMeta({ title: 'Reservation webhooks | Blawby', robots: 'noindex, nofollow' })

const { organizationId } = inject(integrationsKey)!
const api = useDashboardApi()
const path = `/api/organizations/${encodeURIComponent(organizationId)}/integrations/webhooks`
interface Endpoint { id: string; url: string; created_at: string }
const isEndpoint = (value: unknown): value is Endpoint =>
  isRecord(value) && typeof value.id === 'string' && typeof value.url === 'string' && typeof value.created_at === 'string'
const { data, error: loadError, pending, refresh } = await useAsyncData(
  `reservation-webhooks:${organizationId}`,
  () => api(path, { validate: (value): value is { endpoints: Endpoint[] } =>
    isRecord(value) && Array.isArray(value.endpoints) && value.endpoints.every(isEndpoint) }),
  { server: false },
)
const url = ref('')
const signingSecret = ref('')
const saving = ref(false)
const removing = ref('')
const failure = ref('')

async function add() {
  if (!url.value.trim() || saving.value || removing.value) return
  saving.value = true
  failure.value = ''
  try {
    const endpoint = await api(path, {
      method: 'POST', body: { url: url.value.trim() },
      validate: (value): value is { signing_secret: string } => isRecord(value) && typeof value.signing_secret === 'string',
    })
    signingSecret.value = endpoint.signing_secret
    url.value = ''
    await refresh()
  } catch (error) {
    failure.value = getErrorMessage(error, 'Could not add webhook endpoint')
  } finally {
    saving.value = false
  }
}

async function remove(id: string) {
  if (saving.value || removing.value) return
  removing.value = id
  failure.value = ''
  try {
    await api(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE', validate: (value): value is null | undefined => value == null })
    signingSecret.value = ''
    await refresh()
  } catch (error) {
    failure.value = getErrorMessage(error, 'Could not remove webhook endpoint')
  } finally {
    removing.value = ''
  }
}
</script>
