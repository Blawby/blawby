<template>
  <DashboardIndexPanel
    id="organization-domains"
    :title="$t('cms.domains')"
  >
    <div class="w-full py-2">

      <UAlert
        v-if="actionError"
        color="error"
        variant="soft"
        icon="i-lucide-circle-alert"
        :description="actionError"
        class="mb-6"
      />
      <UAlert
        v-if="loadError"
        color="error"
        variant="soft"
        :title="$t('cms.domains_could_not_be_loaded')"
        :description="loadError"
        class="mb-6"
      />

      <div class="space-y-6">
        <!-- Default Website Address (Design System Parity) -->
        <div v-if="domainSettings?.included_address" class="rounded-3xl p-5 sm:p-6 bg-white dark:bg-neutral-900 shadow-[0_4px_24px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_24px_rgba(0,0,0,0.3)]">
          <div class="flex items-center justify-between gap-4">
            <a
              v-if="domainSettings.included_address.url"
              :href="domainSettings.included_address.url"
              target="_blank"
              rel="noopener noreferrer"
              class="font-mono text-base font-semibold text-primary hover:underline inline-flex items-center gap-1.5 truncate"
              data-testid="default-domain-link"
            >
              <span class="truncate">{{ domainSettings.included_address.host }}</span>
              <UIcon name="i-lucide-external-link" class="size-4 shrink-0 text-muted" />
            </a>
            <span v-else class="truncate font-mono text-base font-semibold">{{ domainSettings.included_address.host }}</span>

            <span class="inline-flex items-center gap-1.5 text-xs text-muted shrink-0">
              <span class="size-2 rounded-full" :class="domainSettings.included_address.url ? 'bg-emerald-500' : 'bg-muted'" />
              <span>{{ domainSettings.included_address.status }}</span>
            </span>
          </div>
        </div>

        <!-- Custom Domains Section -->
        <div>
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-base font-semibold text-highlighted"> {{ $t('cms.custom_domain') }} </h3>
            <UButton
              v-if="domainSettings?.action && !domainSettings.action.to"
              icon="i-lucide-plus"
              :aria-label="domainSettings.action.label"
              color="neutral"
              variant="outline"
              class="rounded-full"
              @click="openAddModal"
            />
          </div>

          <!-- Empty state when no custom domains connected -->
          <DashboardEmptyState
            v-if="domainSettings && !loadError && !domainGroups?.length"
            illustration="/images/empty-states/domains.webp"
            :title="domainSettings.empty_title"
          >
            <template #actions>
              <UButton v-if="domainSettings.action?.to" :label="domainSettings.action.label" :to="domainSettings.action.to" color="neutral" variant="outline" />
            </template>
          </DashboardEmptyState>

          <!-- Custom domains list -->
          <div v-else class="space-y-4">
            <div
              v-for="group in domainGroups"
              :key="group.id"
              class="rounded-3xl p-5 sm:p-6 bg-white dark:bg-neutral-900 shadow-[0_4px_24px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_24px_rgba(0,0,0,0.3)]"
              :data-testid="`domain-card-${group.domain}`"
            >
              <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div class="min-w-0">
                  <div class="flex items-center gap-3 flex-wrap">
                    <a
                      :href="`https://${group.domain}`"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="font-mono text-base font-semibold text-primary hover:underline inline-flex items-center gap-1.5 truncate"
                    >
                      <span>{{ group.domain }}</span>
                      <UIcon name="i-lucide-external-link" class="size-4 shrink-0 text-muted" />
                    </a>
                    <span class="inline-flex items-center gap-1.5 text-xs text-muted">
                      <span
                        class="size-2 rounded-full"
                        :class="group.status === 'active' ? 'bg-emerald-500' : group.status === 'failed' ? 'bg-rose-500' : 'bg-amber-500'"
                      />
                      <span>{{ group.status_label }}</span>
                    </span>
                  </div>
                  <p v-if="group.www_domain_id" class="mt-1 text-xs text-muted"> {{ $t('cms.www_value_1_redirects_to_value_2', { value_1: group.root_domain, value_2: group.domain }) }}
                  </p>
                </div>

              <div class="flex items-center gap-2 shrink-0">
                <UButton
                  v-if="primaryAction(group)"
                  size="sm"
                  :icon="primaryAction(group)?.icon"
                  :color="primaryAction(group)?.color"
                  :variant="primaryAction(group)?.variant"
                  :loading="syncingGroupId === group.id || promotingGroupId === group.id"
                  @click="runPrimaryAction(group)"
                >
                  {{ primaryAction(group)?.label }}
                </UButton>

                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  :icon="expandedGroups[group.id] ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
                  @click="toggleGroup(group.id)"
                >
                  {{ expandedGroups[group.id] ? $t('cms.hide_dns') : $t('cms.dns_records') }}
                </UButton>

                <UDropdownMenu :items="domainMenuItems(group)" :content="{ align: 'end' }">
                  <UButton icon="i-lucide-more-horizontal" color="neutral" variant="ghost" size="sm" :aria-label="$t('cms.domain_actions')" />
                </UDropdownMenu>
              </div>
            </div>

            <!-- Expanded DNS Verification Details -->
            <div v-if="expandedGroups[group.id]" class="mt-5 pt-5 border-t border-default space-y-4">
              <p v-if="group.status !== 'active'" class="text-sm text-muted"> {{ $t('cms.after_updating_the_records_at_your_dns_provider_select_check_dns') }} </p>
              <UAlert
                v-if="group.warning || group.error"
                :color="group.error ? 'error' : 'warning'"
                variant="soft"
                :title="group.error ? $t('cms.action_required') : $t('cms.needs_attention')"
                :description="group.error || group.warning || undefined"
              />

              <div class="overflow-x-auto">
                <UTable :data="group.records" :columns="recordColumns">
                  <template #type-cell="{ row }">
                    <UBadge :label="row.original.type" color="neutral" variant="soft" size="xs" />
                  </template>
                  <template #name-cell="{ row }">
                    <code class="block break-all text-xs text-highlighted font-mono">{{ row.original.name }}</code>
                  </template>
                  <template #value-cell="{ row }">
                    <code class="block max-w-full break-all text-xs text-muted font-mono">{{ row.original.value }}</code>
                  </template>
                  <template #actions-cell="{ row }">
                    <UTooltip :text="copiedValue === row.original.value ? $t('cms.copied') : $t('cms.copy_value')">
                      <UButton
                        :icon="copiedValue === row.original.value ? 'i-lucide-check' : 'i-lucide-copy'"
                        :color="copiedValue === row.original.value ? 'success' : 'neutral'"
                        variant="ghost"
                        size="xs"
                        @click="copy(row.original.value)"
                      />
                    </UTooltip>
                  </template>
                </UTable>
              </div>

              <div class="flex flex-col gap-2 text-xs text-muted sm:flex-row sm:items-center sm:justify-between pt-2">
                <div class="flex items-center gap-2">
                  <span role="status">{{ checkRequested === group.id ? $t('cms.domain_check_requested') : group.last_synced_at ? $t('cms.last_checked_value_1', { value_1: formatDateTime(group.last_synced_at) }) : $t('cms.not_checked_yet') }}</span>
                  <UButton v-if="checkRequested === group.id" size="xs" color="neutral" variant="ghost" @click="refreshDomainStatus"> {{ $t('cms.refresh_status') }} </UButton>
                </div>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-refresh-cw"
                  :loading="syncingGroupId === group.id"
                  @click="syncGroup(group)"
                > {{ $t('cms.check_dns') }} </UButton>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    </div>

    <!-- Add Custom Domain Modal (Airbnb Parity) -->
    <UModal v-model:open="addModalOpen" :ui="{ content: 'max-w-md p-6 sm:p-7 rounded-3xl' }">
      <template #content>
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-xl font-semibold text-highlighted">{{ $t('cms.connect_a_custom_domain') }}</h3>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            square
            size="sm"
            :aria-label="$t('cms.close')"
            @click="closeAddModal"
          />
        </div>

        <p class="text-xs sm:text-sm text-muted mb-5 leading-relaxed"> {{ $t('cms.enter_the_domain_you_purchased_from_your_registrar_e_g_godaddy_namecheap') }} </p>

        <UForm :state="addForm" class="space-y-4" @submit="addDomain">
          <UFormField :label="$t('cms.domain_name')" name="domain" :error="addError">
            <UInput
              v-model="addForm.domain"
              :placeholder="$t('cms.example_com')"
              class="w-full"
              :disabled="adding"
              autofocus
            />
          </UFormField>

          <UAlert
            v-if="liveCutoverWarning"
            color="warning"
            variant="soft"
            :title="$t('cms.this_domain_may_already_be_live')"
            :description="liveCutoverWarning.message"
          />

          <SettingRow
            v-if="liveCutoverWarning"
            v-model="addForm.acknowledge_live_cutover"
            :label="$t('cms.i_understand_changing_dns_can_interrupt_the_current_site_until_validation_finishes')"
          />

          <div class="flex items-center justify-between pt-6">
            <UButton
              color="neutral"
              variant="ghost"
              size="lg"
              class="font-semibold"
              :disabled="adding"
              @click="closeAddModal"
            > {{ $t('cms.cancel') }} </UButton>
            <UButton
              type="submit"
              color="neutral"
              variant="solid"
              size="lg"
              class="px-6 rounded-xl font-semibold justify-center"
              :loading="adding"
              :disabled="!addForm.domain.trim() || Boolean(liveCutoverWarning && !addForm.acknowledge_live_cutover)"
              data-testid="submit-add-domain"
            > {{ $t('cms.connect_domain') }} </UButton>
          </div>
        </UForm>
      </template>
    </UModal>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardConfirmDialog from '~/components/dashboard/DashboardConfirmDialog.vue'
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { formatTimestamp } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const confirmDialog = useOverlay().create(DashboardConfirmDialog)
const dashboardApi = useDashboardApi()
const dashboard = useDashboardOrganization()
const route = useRoute()
const { trackDomainConnected } = useAnalytics()

type DomainStatus = 'pending' | 'verifying' | 'active' | 'blocked' | 'failed' | 'disabled'

interface DnsRecord {
  type: string
  name: string
  value: string
  purpose: string
}

interface DomainRow {
  id: string
  domain: string
  type: 'subdomain' | 'custom'
  role: 'canonical' | 'secondary'
  status: DomainStatus
}

interface DomainGroup {
  id: string
  domain: string
  root_domain: string
  role: 'canonical' | 'secondary'
  status: DomainStatus
  status_label: string
  primary_domain_id: string | null
  apex_domain_id: string | null
  www_domain_id: string | null
  domains: DomainRow[]
  records: DnsRecord[]
  warning: string | null
  error: string | null
  last_synced_at: string | null
}

interface DomainsResponse {
  domains: DomainRow[]
  domain_groups: DomainGroup[]
}

interface DomainSettings extends DomainsResponse {
  included_address: { host: string; url: string | null; status: string } | null
  empty_title: string
  action: { label: string; to: string | null } | null
}

interface AddDomainResponse extends DomainsResponse {
  requested_hostnames: string[]
}

interface LiveCutoverWarning {
  hostname: string
  records: Array<{ type: string; value: string }>
  message: string
}

const isDomainRow = (value: unknown): value is DomainRow =>
  isRecord(value)
  && typeof value.id === 'string'
  && typeof value.domain === 'string'
  && (value.type === 'subdomain' || value.type === 'custom')
  && (value.role === 'canonical' || value.role === 'secondary')
  && typeof value.status === 'string'

const isDomainGroup = (value: unknown): value is DomainGroup =>
  isRecord(value)
  && typeof value.id === 'string'
  && typeof value.domain === 'string'
  && typeof value.status_label === 'string'
  && Array.isArray(value.domains)
  && value.domains.every(isDomainRow)
  && Array.isArray(value.records)

const isDomainsResponse = (value: unknown): value is DomainsResponse =>
  isRecord(value)
  && Array.isArray(value.domains)
  && value.domains.every(isDomainRow)
  && Array.isArray(value.domain_groups)
  && value.domain_groups.every(isDomainGroup)

const organizationId = computed(() => dashboard.organization.value?.id ?? null)
if (!organizationId.value) {
  throw createError({ statusCode: 404, get statusMessage() { return t('cms.organization_not_found') } })
}

const { data: domainSettings, error: domainsError, refresh: loadDomains } = await useAsyncData(
  () => `organization-domains:${organizationId.value}`,
  () => dashboardApi<DomainSettings>(`/api/organizations/${organizationId.value}/domains`, {
    validate: (value): value is DomainSettings => {
      if (!isRecord(value)) return false
      const { action, included_address } = value
      return typeof value.empty_title === 'string' && isDomainsResponse(value)
        && (action === null || isRecord(action) && typeof action.label === 'string'
          && (action.to === null || typeof action.to === 'string'))
        && (included_address === null || isRecord(included_address) && typeof included_address.host === 'string'
          && typeof included_address.status === 'string' && (included_address.url === null || typeof included_address.url === 'string'))
    },
  }),
)
const domainGroups = computed(() => domainSettings.value?.domain_groups)

const loadError = computed(() => domainsError.value ? getErrorMessage(domainsError.value, t('cms.failed_to_load_domains')) : null)

const copiedValue = ref<string | null>(null)
const actionError = ref<string | null>(null)
const adding = ref(false)
const syncingGroupId = ref<string | null>(null)
const checkRequested = ref<string | null>(null)
const promotingGroupId = ref<string | null>(null)
const deletingGroupId = ref<string | null>(null)
const expandedGroups = ref<Record<string, boolean>>({})
const addModalOpen = ref(false)
const addError = ref('')
const liveCutoverWarning = ref<LiveCutoverWarning | null>(null)
const addForm = reactive({
  domain: '',
  acknowledge_live_cutover: false,
})

const recordColumns = [
  { accessorKey: 'type', header: 'Type' },
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'value', header: 'Value' },
  { id: 'actions', header: '' },
]

function openAddModal() {
  addModalOpen.value = true
}

function resetAddModal() {
  addError.value = ''
  liveCutoverWarning.value = null
  addForm.domain = ''
  addForm.acknowledge_live_cutover = false
}

function closeAddModal() {
  addModalOpen.value = false
  resetAddModal()
}

async function addDomain() {
  if (!organizationId.value || !addForm.domain.trim()) return
  adding.value = true
  addError.value = ''
  try {
    const response = await dashboardApi<AddDomainResponse>(`/api/organizations/${organizationId.value}/domains`, {
      method: 'POST',
      body: {
        domain: addForm.domain.trim(),
        include_www: true,
        acknowledge_live_cutover: addForm.acknowledge_live_cutover,
      },
      validate: (value): value is AddDomainResponse => {
        const requestedHostnames = isRecord(value) ? value.requested_hostnames : null
        return isDomainsResponse(value)
          && Array.isArray(requestedHostnames)
          && requestedHostnames.every(hostname => typeof hostname === 'string')
      },
    })
    if (domainSettings.value) {
      domainSettings.value = { ...domainSettings.value, domain_groups: mergeGroups(domainSettings.value.domain_groups, response.domain_groups) }
    }
    const newGroup = response.domain_groups?.[0]
    if (newGroup) expandedGroups.value[newGroup.id] = true
    trackDomainConnected(addForm.domain.trim(), organizationId.value)
    closeAddModal()
  } catch (error) {
    const data = error instanceof ApiClientError && isRecord(error.data) ? error.data : {}
    if (data.live_cutover_warning && typeof data.live_cutover_warning === 'object') {
      liveCutoverWarning.value = data.live_cutover_warning as LiveCutoverWarning
      addError.value = ''
    } else {
      liveCutoverWarning.value = null
      addError.value = typeof data.error === 'string'
        ? data.error
        : error instanceof Error ? error.message : t('cms.failed_to_add_domain')
    }
  } finally {
    adding.value = false
  }
}

function mergeGroups(current: DomainGroup[], incoming: DomainGroup[]) {
  const byId = new Map(current.map((group) => [group.id, group]))
  for (const group of incoming) byId.set(group.id, group)
  return Array.from(byId.values()).sort((a, b) => a.domain.localeCompare(b.domain))
}

function toggleGroup(groupId: string) {
  expandedGroups.value[groupId] = !expandedGroups.value[groupId]
}

async function copy(value: string) {
  actionError.value = null
  try {
    await navigator.clipboard.writeText(value)
    copiedValue.value = value
    setTimeout(() => {
      if (copiedValue.value === value) copiedValue.value = null
    }, 1500)
  } catch (cause) {
    actionError.value = getErrorMessage(cause, t('cms.failed_to_copy_to_clipboard'))
  }
}

function primaryAction(group: DomainGroup) {
  if (group.status === 'active' && group.role === 'canonical') return null
  if (group.status === 'active') return { get label() { return t('cms.make_primary') }, icon: 'i-lucide-star', color: 'neutral' as const, variant: 'soft' as const }
  if (group.status === 'pending') return { get label() { return t('cms.configure') }, icon: 'i-lucide-list-checks', color: 'neutral' as const, variant: 'soft' as const }
  if (group.status === 'verifying') return { get label() { return t('cms.check_dns') }, icon: 'i-lucide-refresh-cw', color: 'neutral' as const, variant: 'soft' as const }
  if (group.status === 'failed') return { get label() { return t('cms.retry') }, icon: 'i-lucide-rotate-cw', color: 'error' as const, variant: 'soft' as const }
  return { get label() { return t('cms.resolve') }, icon: 'i-lucide-circle-alert', color: 'error' as const, variant: 'soft' as const }
}

async function runPrimaryAction(group: DomainGroup) {
  if (group.status === 'active' && group.role !== 'canonical') {
    await makePrimary(group)
    return
  }
  if (group.status === 'pending' || group.status === 'blocked') {
    expandedGroups.value[group.id] = true
    return
  }
  await syncGroup(group)
}

async function syncGroup(group: DomainGroup) {
  if (!organizationId.value || !group.primary_domain_id) return
  syncingGroupId.value = group.id
  actionError.value = null
  try {
    await dashboardApi(`/api/organizations/${organizationId.value}/domains/${group.primary_domain_id}/sync`, {
      method: 'POST',
      validate: (value): value is { success: true } => isRecord(value) && value.success === true,
    })
    expandedGroups.value[group.id] = true
    checkRequested.value = group.id
  } catch (cause) {
    actionError.value = getErrorMessage(cause, t('cms.domain_check_failed'))
  } finally {
    syncingGroupId.value = null
  }
}

async function refreshDomainStatus() {
  await loadDomains()
  checkRequested.value = null
}

async function makePrimary(group: DomainGroup) {
  if (!organizationId.value || !group.primary_domain_id) return
  promotingGroupId.value = group.id
  actionError.value = null
  try {
    await dashboardApi(`/api/organizations/${organizationId.value}/domains/${group.primary_domain_id}`, {
      method: 'PATCH',
      body: { role: 'canonical' },
      validate: (value): value is { success: true; domain: ApiRecord } =>
        isRecord(value) && value.success === true && isRecord(value.domain),
    })
    await loadDomains()
  } catch (cause) {
    actionError.value = getErrorMessage(cause, t('cms.failed_to_update_primary_domain'))
  } finally {
    promotingGroupId.value = null
  }
}

async function deleteGroup(group: DomainGroup) {
  if (!organizationId.value || !group.primary_domain_id || deletingGroupId.value) return
  if (!await confirmDialog.open({ get title() { return t('cms.remove_value_1', { value_1: group.domain }) }, get description() { return t('cms.the_domain_stops_serving_this_site') }, get confirmLabel() { return t('cms.remove_domain') }, get cancelLabel() { return t('cms.keep_domain') } })) return
  deletingGroupId.value = group.id
  actionError.value = null
  try {
    for (const domain of group.domains.filter((domain) => domain.type === 'custom')) {
      await dashboardApi(`/api/organizations/${organizationId.value}/domains/${domain.id}`, {
        method: 'DELETE',
        validate: (value): value is { success: true } =>
          isRecord(value) && value.success === true,
      })
    }
    if (domainSettings.value) {
      domainSettings.value = { ...domainSettings.value, domain_groups: domainSettings.value.domain_groups.filter(candidate => candidate.id !== group.id) }
    }
  } catch (cause) {
    await loadDomains()
    actionError.value = getErrorMessage(cause, t('cms.failed_to_remove_domain'))
  } finally {
    deletingGroupId.value = null
  }
}

function domainMenuItems(group: DomainGroup) {
  return [[
    { get label() { return t('cms.visit') }, icon: 'i-lucide-external-link', to: `https://${group.domain}`, target: '_blank' },
    { get label() { return copiedValue.value === group.domain ? t('cms.copied') : t('cms.copy_domain') }, icon: copiedValue.value === group.domain ? 'i-lucide-check' : 'i-lucide-copy', onSelect: () => copy(group.domain) },
    { get label() { return t('cms.delete') }, icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => deleteGroup(group) },
  ]]
}

function formatDateTime(value: string) {
  return formatTimestamp(value, interfaceLocale.value, 'UTC') + ' UTC'
}

watch(() => route.params.org_slug, () => {
  expandedGroups.value = {}
})

watch(() => addForm.domain, () => {
  liveCutoverWarning.value = null
  addForm.acknowledge_live_cutover = false
})
watch(addModalOpen, (open) => {
  if (!open) resetAddModal()
})

useSeoMeta({ title: () => t('cms.domains_blawby_dashboard'), robots: 'noindex, nofollow' })
</script>
