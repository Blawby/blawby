<template>
  <div class="space-y-6">
    <!-- Which page these questions belong to. A location's questions are its own; only the site's are filed by page. -->
    <div v-if="!locationScope" class="flex justify-end">
      <USelect v-model="selectedPagePath" :items="pageScopes" class="w-48" :aria-label="$t('cms.q_a_page_scope')" />
    </div>

  <DashboardListEditor
    v-model:editing="editing"
    title="Q&A"
    :items="listItems"
    :loading="status === 'pending'"
    :error="qaError ? getErrorMessage(qaError, $t('cms.q_a_request_failed')) : null"
    :empty-title="locationScope ? $t('cms.no_q_a_yet') : $t('cms.no_site_q_a_yet')"
    empty-illustration="/images/empty-states/questions.webp"
    :add-label="$t('cms.add_a_question')"
    reorderable
    :removing-id="removingId"
    @add="openNew"
    @remove="removeItem"
    @move="move"
  >
    <template #item="{ item }">
      <div class="flex flex-wrap items-center gap-2">
        <UBadge :color="item.row.status === 'published' ? 'success' : 'neutral'" variant="soft">{{ item.row.status }}</UBadge>
        <UBadge v-if="item.row.source === 'import'" color="neutral" variant="subtle">{{ $t('cms.from_google') }}</UBadge>
        <span v-if="item.row.upvote_count" class="text-xs text-muted">{{ $t('cms.value_1_upvotes', { value_1: item.row.upvote_count }) }}</span>
      </div>
      <p class="mt-2 text-sm font-medium text-highlighted">{{ item.title }}</p>
      <p class="mt-1 line-clamp-2 text-sm text-muted" :class="item.row.answer ? '' : 'italic'">{{ item.row.answer || $t('cms.no_answer_yet') }}</p>
    </template>
  </DashboardListEditor>
  <UAlert v-if="listError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="listError" />
  </div>
</template>

<script setup lang="ts">
import DashboardListEditor from '~/components/dashboard/DashboardListEditor.vue'
import { getErrorMessage } from '~/utils/errors'
import { websiteSettingsKey, type TenantPageListRow } from '~/composables/useTenantPageDraft'
import { isQaDeleted, isQaResponse, qaIndexKey, qaRecordKey, type QaRow } from '~/utils/organization-qa'
const { t } = useI18n()

/** Set when this list is a location's Q&A rather than the site's. */
// The location the URL scopes this to with `?location_id=`, or none for the whole site.
const locationScope = useLocationScope()

const dashboardApi = useDashboardApi()
const realtime = useDashboardInvalidations()
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const organizationId = useDashboardOrganizationId()
const selectedPagePath = computed({
  get() {
    if (locationScope.value || route.query.page_path === undefined) return 'general'
    const pagePath = route.query.page_path
    if (typeof pagePath !== 'string' || !pagePath.trim() || !pagePath.startsWith('/') || pagePath.startsWith('//')) {
      throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_one_page_for_these_questions') }, fatal: true })
    }
    return pagePath
  },
  set(value: string) {
    void router.replace({ query: { ...route.query, page_path: value === 'general' ? undefined : value } })
  },
})

const qaEndpoint = computed(() => locationScope.value
  ? `/api/editor/organizations/${organizationId}/locations/${locationScope.value}/qa`
  : `/api/editor/organizations/${organizationId}/qa`)

const { data: website } = useNuxtData<{ pages: TenantPageListRow[] }>(websiteSettingsKey(String(route.params.org_slug)))

const pagePath = computed(() => selectedPagePath.value === 'general' ? null : selectedPagePath.value)
const { data, refresh, error: qaError, status } = await useWebsiteIndexData(
  () => qaIndexKey(organizationId, locationScope.value, pagePath.value),
  () => dashboardApi(qaEndpoint.value, {
    query: { ...(pagePath.value ? { page_path: pagePath.value } : {}), ...(!locationScope.value ? { scopes: '1' } : {}) },
    validate: (value): value is { qa: QaRow[]; page_scopes?: Array<{ page_path: string }> } =>
      isQaResponse(value) && (locationScope.value !== null || ('page_scopes' in value && Array.isArray(value.page_scopes))),
  }),
)

const pageScopes = computed(() => {
  const scopes = new Map<string, string>()
  scopes.set('general', 'Whole site')

  for (const page of website.value?.pages ?? []) {
    if (page.path && !scopes.has(page.path)) {
      scopes.set(page.path, page.title || page.path)
    }
  }

  for (const scope of data.value?.page_scopes ?? []) {
    if (scope.page_path && !scopes.has(scope.page_path)) {
      scopes.set(scope.page_path, scope.page_path)
    }
  }

  return Array.from(scopes.entries()).map(([value, label]) => ({ label, value }))
})
const qaRows = computed(() => data.value?.qa ?? [])
// A Google question is Google's: the server refuses to change or remove one,
// so the row shows no remove control rather than offering a click that fails.
const listItems = computed(() => qaRows.value.map(row => ({
  id: row.id,
  title: row.question,
  removable: row.source !== 'import',
  to: router.resolve({ path: `${level.path.value}/${row.id}`, query: route.query }).fullPath,
  row,
})))

const editing = ref(false)
const removingId = ref<string | null>(null)
const listError = ref<string | null>(null)

// A question opens its own level rather than a sheet over the list, so the
// record has a URL and adding and editing are the same screen. The page the
// list is filtered to rides along as the new record's intended scope.
function openNew() {
  void navigateTo({ path: `${level.path.value}/new`, query: { ...(locationScope.value ? { location_id: locationScope.value } : {}), ...(pagePath.value ? { page_path: pagePath.value } : {}) } })
}

async function removeItem(item: { id: string }) {
  removingId.value = item.id
  listError.value = null
  try {
    await dashboardApi(`${qaEndpoint.value}/${item.id}`, {
      method: 'DELETE',
      query: pagePath.value ? { page_path: pagePath.value } : undefined,
      validate: isQaDeleted,
    })
    const key = qaRecordKey(organizationId, locationScope.value, item.id)
    realtime.held.take(`website:${key}`)
    clearNuxtData(key)
    await refresh()
  } catch (error) {
    listError.value = error instanceof Error ? error.message : t('cms.failed_to_remove_question')
  } finally {
    removingId.value = null
  }
}

async function move(item: { id: string }, direction: -1 | 1) {
  const index = qaRows.value.findIndex(row => row.id === item.id)
  const current = qaRows.value[index]
  const target = qaRows.value[index + direction]
  if (!current || !target) return
  listError.value = null
  try {
    await dashboardApi(`${qaEndpoint.value}/reorder`, {
      method: 'POST',
      body: { ...(locationScope.value ? {} : { page_path: pagePath.value }), updates: [{ id: current.id, sort_order: target.sort_order }, { id: target.id, sort_order: current.sort_order }] },
      validate: (value): value is { updated: number } =>
        isRecord(value) && typeof value.updated === 'number',
    })
  } catch (error) {
    listError.value = error instanceof Error ? error.message : t('cms.failed_to_move_question')
  }
  await refresh()
}

// Switching scope shows a different list, so the edit state goes with it.
watch(selectedPagePath, () => {
  editing.value = false
})
</script>
