<template>
  <DashboardIndexPanel id="organization-redirects" title="Redirects">
    <div class="w-full space-y-6 py-2">
      <UAlert v-if="actionError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="actionError" />
      <UAlert v-if="loadError" color="error" variant="soft" title="Redirects could not be loaded" :description="loadError" />

      <UForm :state="form" class="grid gap-3 sm:grid-cols-[1fr_1fr_10rem_auto] sm:items-end" @submit="addRedirect">
        <UFormField label="From" name="from_path">
          <UInput v-model="form.from_path" placeholder="/old-page" class="w-full" data-testid="redirect-from" />
        </UFormField>
        <UFormField label="To" name="to_path">
          <UInput v-model="form.to_path" placeholder="/new-page" :disabled="form.type === 'gone'" class="w-full" data-testid="redirect-to" />
        </UFormField>
        <UFormField label="Type" name="type">
          <USelect v-model="form.type" :items="typeItems" class="w-full" />
        </UFormField>
        <UButton type="submit" label="Add redirect" color="neutral" :loading="adding" :disabled="!canAdd" />
      </UForm>

      <DashboardEmptyState
        v-if="redirects && !loadError && !redirects.length"
        illustration="/images/empty-states/documents.webp"
        title="No redirects"
      />
      <UTable v-else-if="redirects?.length" :data="redirects" :columns="columns">
        <template #from_path-cell="{ row }">
          <code class="break-all font-mono text-xs text-highlighted">{{ row.original.from_path }}</code>
        </template>
        <template #to_path-cell="{ row }">
          <code v-if="row.original.to_path" class="break-all font-mono text-xs text-highlighted">{{ row.original.to_path }}</code>
          <span v-else class="text-muted">—</span>
        </template>
        <template #type-cell="{ row }">
          <UBadge :label="typeLabel(row.original)" color="neutral" variant="soft" size="xs" />
        </template>
        <template #created_at-cell="{ row }">
          <span class="text-muted">{{ formatTimestamp(row.original.created_at, 'en', 'UTC', { dateStyle: 'medium' }) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <UButton
            icon="i-lucide-trash-2"
            :aria-label="`Delete the redirect from ${row.original.from_path}`"
            color="neutral"
            variant="ghost"
            :loading="deletingId === row.original.id"
            @click="removeRedirect(row.original)"
          />
        </template>
      </UTable>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardConfirmDialog from '~/components/dashboard/DashboardConfirmDialog.vue'
import { formatTimestamp } from '~/utils/timezone'

definePageMeta({ layout: 'dashboard' })

interface SiteRedirect {
  id: string
  from_path: string
  to_path: string | null
  status_code: number
  behavior: string
  locale: string
  created_at: string
}

const confirmDialog = useOverlay().create(DashboardConfirmDialog)
const dashboardApi = useDashboardApi()
const dashboard = useDashboardOrganization()
const organizationId = computed(() => dashboard.organization.value?.id ?? null)
if (!organizationId.value) throw createError({ statusCode: 404, statusMessage: 'Organization not found' })
const base = computed(() => `/api/editor/organizations/${organizationId.value}/redirects`)

const isRedirect = (value: unknown): value is SiteRedirect => isRecord(value)
  && typeof value.id === 'string' && typeof value.from_path === 'string'
  && (value.to_path === null || typeof value.to_path === 'string')
  && typeof value.status_code === 'number' && typeof value.behavior === 'string' && typeof value.created_at === 'string'

const { data, error, refresh } = await useAsyncData(
  () => `organization-redirects:${organizationId.value}`,
  () => dashboardApi<{ redirects: SiteRedirect[] }>(base.value, {
    validate: (value): value is { redirects: SiteRedirect[] } => isRecord(value) && Array.isArray(value.redirects) && value.redirects.every(isRedirect),
  }),
)
const redirects = computed(() => data.value?.redirects)
const loadError = computed(() => error.value ? getErrorMessage(error.value, 'Failed to load redirects') : null)

const columns = [
  { accessorKey: 'from_path', header: 'From' },
  { accessorKey: 'to_path', header: 'To' },
  { id: 'type', header: 'Type' },
  { accessorKey: 'created_at', header: 'Added' },
  { id: 'actions', header: '' },
]
const typeItems = [
  { value: '301', label: '301 Permanent' },
  { value: '302', label: '302 Temporary' },
  { value: '307', label: '307 Temporary' },
  { value: '308', label: '308 Permanent' },
  { value: 'gone', label: '410 Gone' },
]
const typeLabel = (row: SiteRedirect) => row.behavior === 'gone' ? '410 Gone' : typeItems.find(item => item.value === String(row.status_code))?.label ?? String(row.status_code)

const form = reactive({ from_path: '', to_path: '', type: '301' })
const adding = ref(false)
const deletingId = ref<string | null>(null)
const actionError = ref<string | null>(null)
const canAdd = computed(() => Boolean(form.from_path.trim()) && (form.type === 'gone' || Boolean(form.to_path.trim())))

async function addRedirect() {
  if (!canAdd.value) return
  adding.value = true
  actionError.value = null
  try {
    const row = form.type === 'gone'
      ? { from_path: form.from_path.trim(), behavior: 'gone' }
      : { from_path: form.from_path.trim(), to_path: form.to_path.trim(), status_code: Number(form.type) }
    await dashboardApi(base.value, {
      method: 'POST',
      body: { redirects: [row] },
      validate: (value): value is { redirects: SiteRedirect[] } => isRecord(value) && Array.isArray(value.redirects) && value.redirects.every(isRedirect),
    })
    form.from_path = ''
    form.to_path = ''
    await refresh()
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'The redirect could not be added')
  } finally {
    adding.value = false
  }
}

async function removeRedirect(row: SiteRedirect) {
  if (!await confirmDialog.open({ title: `Delete the redirect from ${row.from_path}`, description: 'Visitors to the old path will no longer be sent on.', confirmLabel: 'Delete redirect', cancelLabel: 'Keep redirect' })) return
  deletingId.value = row.id
  actionError.value = null
  try {
    await dashboardApi(`${base.value}/${encodeURIComponent(row.id)}`, {
      method: 'DELETE',
      validate: (value): value is { deleted: { id: string } } => isRecord(value) && isRecord(value.deleted) && value.deleted.id === row.id,
    })
    await refresh()
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'The redirect could not be deleted')
  } finally {
    deletingId.value = null
  }
}
</script>
