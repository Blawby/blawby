<template>
  <UDashboardSearch
    v-model:open="open"
    v-model:search-term="searchTerm"
    shortcut=""
    title="Search"
    description="Search this organization"
    placeholder="Search…"
    size="lg"
    :fullscreen="!navigationWidth"
    :groups="groups"
    :loading="loading || navigation.pending.value"
    :color-mode="false"
  >
    <template v-if="searchTerm.trim()" #empty="{ searchTerm: query }">
      <DashboardEmptyState v-if="!error && !loading && !navigation.pending.value" illustration="/images/empty-states/search-empty.webp" :title="`No results for “${query}”`" />
    </template>
    <template v-if="error" #footer>
      <DashboardEmptyState :failure="navigation.error.value || requestError" title="Search could not be completed" :description="error" data-testid="dashboard-search-error" />
    </template>
  </UDashboardSearch>
</template>

<script setup lang="ts">
import type { CommandPaletteGroup, CommandPaletteItem } from '@nuxt/ui'
import type { PublicSearchResult } from '~/server/utils/public-search'
import { dashboardFetch } from '~/composables/dashboardFetch'
import { normalizeApiError, type ApiClientError } from '~/utils/api-clients'

interface SearchResponse {
  results: PublicSearchResult[]
}

type PaletteGroup = CommandPaletteGroup

const RESULT_GROUP_LABEL: Partial<Record<PublicSearchResult['type'], string>> = {
  product: 'Catalog',
  collection: 'Catalog',
  location: 'Locations',
  qa: 'Q&A',
  post: 'Posts',
  page: 'Pages',
  blog: 'Articles',
  thread: 'Messages',
  member: 'Team',
  media: 'Media',
  doc: 'Guides',
  faq: 'Help answers',
}

const open = defineModel<boolean>('open', { required: true })
// As with Menu, use a full screen on mobile and a dialog on desktop.
const navigationWidth = useDashboardBreakpoint('md')
// Search reads the business's records and reuses Menu's settings destinations.
const router = useRouter()
const menu = useDashboardMenu()
const navigation = useOrganizationSettingsNavigation(menu.organization, menu.scopeModel)
const searchTerm = ref('')
const loading = ref(false)
/** Why the last search failed; the palette shows it in place of results. */
const requestError = shallowRef<ApiClientError | null>(null)
const error = computed(() => navigation.error.value
  ? getErrorMessage(navigation.error.value, 'The Menu could not be loaded.')
  : requestError.value?.message ?? null)
const results = shallowRef<PaletteGroup[]>([])

// The Menu's rows, for the palette's own filter to work through.
function navigationGroups(): PaletteGroup[] {
  const groups: PaletteGroup[] = []
  for (const group of navigation.groups.value) {
    const items: CommandPaletteItem[] = []
    for (const item of group.items) {
      const to = item.to
      if (!to) continue
      items.push({ id: item.id, label: item.label, suffix: item.summary, icon: item.icon, onSelect: () => { void router.push(to) } })
    }
    if (items.length) groups.push({ id: `nav-${group.id}`, label: group.label ?? 'Menu', items })
  }
  return groups
}

// The business's records from the server first, then the Menu's rows.
const groups = computed<PaletteGroup[]>(() => results.value.concat(navigationGroups()))

let debounceHandle: ReturnType<typeof setTimeout> | null = null
let requestSequence = 0

function groupResults(rows: PublicSearchResult[]): PaletteGroup[] {
  const byLabel = new Map<string, CommandPaletteItem[]>()
  for (const result of rows) {
    const label = RESULT_GROUP_LABEL[result.type] ?? 'Results'
    const items = byLabel.get(label) ?? []
    const item: CommandPaletteItem = {
      id: result.id,
      label: result.title,
      // A record with no words of its own repeats its title as its snippet; once is enough.
      suffix: result.snippet === result.title ? undefined : result.snippet,
      icon: `i-lucide-${result.icon}`,
      onSelect: () => { void router.push(result.path) },
    }
    items.push(item)
    byLabel.set(label, items)
  }
  // Results are already server-filtered against searchTerm — ignoreFilter stops
  // CommandPalette's own client-side Fuse re-filtering from hiding relevant
  // matches the server already decided to return.
  return [...byLabel.entries()].map(([label, items]) => ({ id: label, label, items, ignoreFilter: true }))
}

let activeController: AbortController | null = null

async function runSearch() {
  activeController?.abort()
  activeController = null
  const normalized = searchTerm.value.trim()
  const organization = menu.organization.value
  if (!normalized || !organization) {
    requestSequence += 1
    results.value = []
    requestError.value = null
    loading.value = false
    return
  }

  const requestId = ++requestSequence
  const controller = new AbortController()
  activeController = controller
  loading.value = true
  requestError.value = null
  try {
    const response = await dashboardFetch<SearchResponse>('/api/dashboard/search', { orgSlug: organization.slug }, {
      signal: controller.signal,
      validate: validateApiShape({ results: 'array' }),
      query: { q: normalized },
    })
    if (requestId !== requestSequence || controller.signal.aborted || menu.organization.value?.id !== organization.id) return
    results.value = groupResults(response.results ?? [])
  } catch (failure) {
    // A search the next keystroke cancelled was replaced, not failed.
    if (requestId !== requestSequence || controller.signal.aborted || menu.organization.value?.id !== organization.id) return
    results.value = []
    requestError.value = normalizeApiError(failure, 'Search failed')
  } finally {
    if (activeController === controller) activeController = null
    if (requestId === requestSequence) loading.value = false
  }
}

watch([searchTerm, () => menu.organization.value?.id], ([term, organizationId]) => {
  if (debounceHandle) clearTimeout(debounceHandle)
  activeController?.abort()
  requestSequence += 1
  results.value = []
  requestError.value = null
  loading.value = Boolean(term.trim() && organizationId)
  if (loading.value) debounceHandle = setTimeout(() => { void runSearch() }, 120)
})

onBeforeUnmount(() => {
  if (debounceHandle) clearTimeout(debounceHandle)
  activeController?.abort()
  activeController = null
})
</script>
