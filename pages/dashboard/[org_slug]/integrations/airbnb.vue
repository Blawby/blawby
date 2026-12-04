<template>
  <DashboardLeafPanel
    id="integration-airbnb"
    icon="i-simple-icons-airbnb"
    :title="$t('cms.airbnb_sync')"
    :lead="integrationDefinition('airbnb', registryLocale).purpose"
    :error="panelError"
    :footer="Boolean(applyLabel)"
    :save-label="applyLabel"
    :saving="applying"
    :disabled="pending || resolving.size > 0"
    @save="apply"
  >
    <!-- The sync is Business. A connection made under a lapsed plan, in whatever state, can still be disconnected. -->
    <OfferCard v-if="!entitled && (!status || status.status === 'not_connected')" :offer="offer('airbnb_sync', registryLocale)" />
    <IntegrationLeaf
      v-else
      v-model:selected="checked"
      integration="airbnb"
      :state="connection ? 'connected' : 'not_connected'"
      :connection="connection"
      :connecting="starting"
      :disconnecting="disconnecting"
      :items="connected ? rows : null"
      :items-lead="$t('cms.checked_listings_keep_their_calendar_prices_and_guest_messages_in_sync_with')"
      :items-loading="listingsPending"
      :items-empty="$t('cms.airbnb_returned_no_listings_for_this_account_check_that_you_connected_your')"
      :items-status="itemsStatus"
      :applying="applying || pending"
      @connect="startConnection"
      @choose="choose"
      @act="actOnListing"
      @retry-failed="retryFailed"
    >
      <!-- Each Airbnb account linked to this business; a host may link several, each disconnected on its own. -->
      <template #account>
        <section class="space-y-3.5">
          <h2 class="text-lg font-semibold text-highlighted">{{ connectedAccounts.length > 1 ? $t('cms.accounts') : $t('cms.account') }}</h2>
          <div v-for="account in connectedAccounts" :key="account.channel_id" class="flex items-center gap-3.5">
            <UAvatar :alt="accountsListingName(account.channel_id)" aria-hidden="true" :ui="{ root: 'size-14 text-xl' }" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-[17px] font-semibold text-highlighted">{{ accountsListingName(account.channel_id) }}</p>
              <p class="text-sm text-muted">{{ $t('cms.value_1_linked', { value_1: account.listing_count }) }}<template v-if="connection?.note"> · <span class="text-warning">{{ connection.note }}</span></template></p>
              <p v-if="account.disconnect_error" class="text-sm text-error">{{ account.disconnect_error }}</p>
            </div>
          </div>
          <UButton v-if="canManage && entitled" icon="i-lucide-plus" color="neutral" variant="soft" :loading="starting" @click="startConnection">
            {{ connected ? $t('cms.connect_another_airbnb_account') : $t('cms.continue_with_airbnb') }}
          </UButton>
        </section>
      </template>
      <template #connected>
        <section v-if="missingListings.length" class="space-y-3.5">
          <div>
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.missing_from_airbnb') }}</h2>
            <p class="mt-1 text-sm text-muted">{{ $t('cms.airbnb_no_longer_lists_these_homes_on_this_account_stopping_airbnb_sync') }}</p>
          </div>
          <div class="divide-y divide-default">
            <div v-for="listing in missingListings" :key="listing.listing_id" class="flex items-center justify-between gap-3.5 py-3.5">
              <NuxtLink :to="`/dashboard/${String(route.params.org_slug)}/products/${listing.product_id}`" class="font-medium text-highlighted underline underline-offset-4">
                {{ listing.internal_name }}
              </NuxtLink>
              <UButton v-if="canManage" color="neutral" variant="soft" :disabled="applying || pending || disconnecting" @click="submitChanges({ stop_listing_ids: [listing.listing_id] })"> {{ $t('cms.stop_airbnb_sync') }} </UButton>
            </div>
          </div>
        </section>
      </template>
      <!-- Disconnect is each linked account's own text link. -->
      <template #disconnect>
        <div v-if="canManage" class="flex flex-col items-start gap-2">
          <UButton
            v-for="account in connectedAccounts"
            :key="account.channel_id"
            color="neutral"
            variant="link"
            class="px-0 font-semibold text-highlighted underline underline-offset-4"
            :loading="account.status === 'disconnecting'"
            :disabled="disconnecting || applying || pending"
            @click="disconnect(account)"
          >
            {{ account.disconnect_error ? $t('cms.retry_disconnecting') : $t('cms.disconnect') }} {{ connectedAccounts.length > 1 ? accountsListingName(account.channel_id) : $t('cms.airbnb') }}
          </UButton>
        </div>
      </template>
    </IntegrationLeaf>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import IntegrationLeaf, { type IntegrationLeafConnection, type IntegrationLeafItem, type IntegrationLeafItemsStatus } from '~/components/dashboard/IntegrationLeaf.vue'
import AirbnbListingDetailsDialog, { type AirbnbListingDetails } from '~/components/dashboard/AirbnbListingDetailsDialog.vue'
import AirbnbExistingHomeDialog from '~/components/dashboard/AirbnbExistingHomeDialog.vue'
import AirbnbListingPriceDialog, { type ListingPriceAdjustment } from '~/components/dashboard/AirbnbListingPriceDialog.vue'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import DashboardConfirmDialog from '~/components/dashboard/DashboardConfirmDialog.vue'
import OfferCard from '~/components/dashboard/OfferCard.vue'
import { integrationDefinition, itemsApplyLabel, itemsCount } from '~/shared/integrations'
import { IMPORT_STAGES, importStageTitle, isInterruptedStage, type ImportStage } from '~/shared/airbnb-import'
import { isSuccessfulChannelPush, type SuccessfulChannelPush } from '~/shared/channel-push'
import { offer } from '~/shared/offers'
import { getErrorMessage } from '~/utils/errors'
import { organizationRoles } from '~/utils/organization-access'
import { integrationsKey } from '../integrations.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

/*
  The Airbnb sync checklist, as the iOS app has it: every listing on the
  connected account, checked when it syncs with Blawby. Checking one brings
  it over and turns its sync on; unchecking stops the sync and keeps the home
  as a free draft. The changes apply together from one button, after the plan
  check, and Blawby runs them in the background (sync.post, then sync.get
  until nothing is waiting). A listing Airbnb left details out of gets them in
  its own dialog first. "Use existing home" syncs a listing onto a home that
  already syncs instead (a backup listing of the same unit), so both share
  its calendar; a listing with its own home is merged into the chosen one.
*/
interface AirbnbAccount {
  channel_id: string | null
  status: 'not_connected' | 'authorizing' | 'connected' | 'disconnecting'
  connected_at: string | null
  listing_count: number
  channel_active: boolean
  /** Why the last disconnect failed; null when none did. */
  disconnect_error: string | null
}

interface AirbnbStatus extends AirbnbAccount { connections: AirbnbAccount[] }

type ListingImport = { status: 'not_imported' } | ({ status: 'imported'; product_id: string; stage: ImportStage; syncing: boolean; own_rate_plan: boolean } & ListingPriceAdjustment)
interface AirbnbListing { id: string; channel_id: string; title: string; city: string; country_code: string; import: ListingImport; review_required: boolean }
interface MissingAirbnbListing { listing_id: string; product_id: string; internal_name: string }
interface SyncRequest { sync?: Array<{ listing_id: string; product_id?: string; own_home?: true; details?: Record<string, string> }>; stop_listing_ids: string[] }

interface SyncChange {
  listing_id: string
  product_id: string | null
  action: 'sync' | 'stop'
  own_home: boolean
  status: 'queued' | 'running' | 'done' | 'failed'
  stage: ImportStage | null
  error: { code: string; message: string } | null
}

const integrations = inject(integrationsKey)!
const route = useRoute()
const dashboardApi = useDashboardApi()
const dashboard = useDashboardOrganization()
const entitled = computed(() => dashboard.entitlements.value.channel_sync === true)
const canManage = computed(() => dashboard.organization.value?.role.split(',').some((role) => {
  const access = organizationRoles[role.trim() as keyof typeof organizationRoles]
  return access?.authorize({ integrations: ['update'] }).success === true
}) ?? false)
const api = `/api/organizations/${integrations.organizationId}/integrations/airbnb`
const confirmDialog = useOverlay().create(DashboardConfirmDialog)
const detailsDialog = useOverlay().create(AirbnbListingDetailsDialog)
const homeDialog = useOverlay().create(AirbnbExistingHomeDialog)
const priceDialog = useOverlay().create(AirbnbListingPriceDialog)

const isStage = (value: unknown): value is ImportStage => typeof value === 'string' && (IMPORT_STAGES as readonly string[]).includes(value)
const isAccount = (value: unknown): value is AirbnbAccount =>
  isRecord(value) && ['not_connected', 'authorizing', 'connected', 'disconnecting'].includes(String(value.status))
  && (value.connected_at === null || typeof value.connected_at === 'string') && typeof value.listing_count === 'number'
  && (value.channel_id === null || typeof value.channel_id === 'string')
  && (value.disconnect_error === null || typeof value.disconnect_error === 'string')
const isStatus = (value: unknown): value is AirbnbStatus =>
  isAccount(value) && 'connections' in value && Array.isArray(value.connections) && value.connections.every(isAccount)
const isListing = (value: unknown): value is AirbnbListing =>
  isRecord(value) && typeof value.id === 'string' && typeof value.channel_id === 'string' && typeof value.title === 'string' && isRecord(value.import)
  && typeof value.review_required === 'boolean'
  && (value.import.status === 'not_imported' || (value.import.status === 'imported' && typeof value.import.product_id === 'string' && isStage(value.import.stage) && typeof value.import.syncing === 'boolean'))
const isListings = (value: unknown): value is { listings: AirbnbListing[]; missing_listings: MissingAirbnbListing[] } =>
  isRecord(value) && Array.isArray(value.listings) && value.listings.every(isListing)
  && Array.isArray(value.missing_listings) && value.missing_listings.every(listing => isRecord(listing)
    && typeof listing.listing_id === 'string' && typeof listing.product_id === 'string' && typeof listing.internal_name === 'string')
const isChange = (value: unknown): value is SyncChange =>
  isRecord(value) && typeof value.listing_id === 'string' && (value.action === 'sync' || value.action === 'stop') && typeof value.own_home === 'boolean'
  && ['queued', 'running', 'done', 'failed'].includes(String(value.status)) && (value.stage === null || isStage(value.stage))
  && (value.error === null || (isRecord(value.error) && typeof value.error.message === 'string'))
  && (value.status !== 'failed' || value.error !== null)
const isChanges = (value: unknown): value is { listings: SyncChange[] } => isRecord(value) && Array.isArray(value.listings) && value.listings.every(isChange)
const isDetails = (value: unknown): value is AirbnbListingDetails =>
  isRecord(value) && typeof value.currency === 'string' && typeof value.max_guests === 'number' && typeof value.nightly_rate === 'string'
  && Array.isArray(value.missing_fields) && ['check_in_time', 'check_in_end_time', 'check_out_time'].every(key => value[key] === null || typeof value[key] === 'string')
const isStart = (value: unknown): value is { authorization_url: string } => isRecord(value) && typeof value.authorization_url === 'string'
const isDisconnect = (value: unknown): value is { disconnected: boolean } => isRecord(value) && typeof value.disconnected === 'boolean'

type SyncedHome = { product_id: string; internal_name: string; currency: CurrencyCode; channel: { status: string } | null }
const isSyncedHome = (home: unknown): home is SyncedHome => isRecord(home)
  && typeof home.product_id === 'string' && typeof home.internal_name === 'string' && typeof home.currency === 'string' && isCurrencyCode(home.currency)
  && (home.channel === null || (isRecord(home.channel) && typeof home.channel.status === 'string'))
type AirbnbWorkspace = {
  home_context: { homes: SyncedHome[] }
  connection: AirbnbStatus
  inventory: { listings: AirbnbListing[]; missing_listings: MissingAirbnbListing[] } | null
  listing_details: Array<AirbnbListingDetails & { id: string }>
  member_options: Array<{ value: string; label: string }>
  jobs: SyncChange[]
}
const isAirbnbWorkspace = (value: unknown): value is AirbnbWorkspace =>
  isRecord(value) && isStatus(value.connection) && (value.connection.status === 'connected' ? isListings(value.inventory) : value.inventory === null)
  && Array.isArray(value.listing_details) && value.listing_details.every(detail => isRecord(detail) && typeof detail.id === 'string' && isDetails(detail))
  && (value.inventory === null || isListings(value.inventory) && value.inventory.listings.every(listing => !listing.review_required || (value.listing_details as Array<{ id: string }>).some(detail => detail.id === listing.id)))
  && Array.isArray(value.member_options) && value.member_options.every(option => isRecord(option) && typeof option.value === 'string' && typeof option.label === 'string')
  && Array.isArray(value.jobs) && value.jobs.every(isChange)
  && isRecord(value.home_context) && Array.isArray(value.home_context.homes) && value.home_context.homes.every(isSyncedHome)

const { data: workspace, error: statusError, pending: listingsPending, refresh: refreshWorkspace } = await useAsyncData(
  () => `integration-airbnb-workspace:${integrations.organizationId}`,
  () => dashboardApi(`${api}/status`, { query: { view: 'workspace' }, validate: isAirbnbWorkspace }),
)
const status = computed(() => workspace.value?.connection)
const connected = computed(() => status.value?.status === 'connected')
const connectedAccounts = computed(() => status.value?.connections.flatMap(account => account.channel_id ? [{ ...account, channel_id: account.channel_id }] : []) ?? [])
function accountsListingName(channelId: string) {
  return workspace.value?.inventory?.listings.find(listing => listing.channel_id === channelId)?.title ?? 'Airbnb account'
}
const listings = computed(() => workspace.value?.inventory?.listings ?? [])
const syncedHomes = computed(() => workspace.value?.home_context.homes.filter(home => home.channel?.status === 'connected') ?? [])
/** The existing home the host chose for a listing, by listing id; sent as its product_id when the change applies. */
const assigned = ref<Record<string, string>>({})
/** Listings sharing a home the host chose to give their own home again; sent as own_home. */
const ownHome = ref<string[]>([])
const homesFor = (listing: AirbnbListing) => syncedHomes.value.filter(home => listing.import.status !== 'imported' || home.product_id !== listing.import.product_id)
/** Another listing on the account is on this listing's home. */
const sharesHome = (listing: AirbnbListing) => listing.import.status === 'imported'
  && listings.value.some(other => other.id !== listing.id && other.import.status === 'imported' && other.import.product_id === (listing.import as { product_id: string }).product_id)
const canUseExistingHome = (listing: AirbnbListing) => canManage.value && (homesFor(listing).length > 0 || sharesHome(listing))
  && (listing.import.status === 'not_imported' || listing.import.stage === 'complete' || listing.import.stage === 'draft')
/** A listing's price against its home's, as its row reads it. */
function priceNote(listing: AirbnbListing): string | null {
  if (listing.import.status !== 'imported' || !listing.import.own_rate_plan) return null
  const { price_adjustment_type: type, price_adjustment: value } = listing.import
  if (type === null || value === null) return 'Home’s price'
  const currency = syncedHomes.value.find(home => home.product_id === (listing.import as { product_id: string }).product_id)?.currency
  if (type === 'amount' && !currency) return 'Home’s price, adjusted'
  const amount = type === 'percent' ? `${Math.abs(value)}%` : formatMinorAmount(Math.abs(value), currency!)
  return `Home’s price ${value > 0 ? '+' : '−'} ${amount}`
}
const missingListings = computed(() => workspace.value?.inventory?.missing_listings ?? [])

const { data: changes, error: changesError, refresh: refreshChanges, clear: clearChanges } = useAsyncData(
  () => `integration-airbnb-sync:${integrations.organizationId}`,
  () => dashboardApi(`${api}/sync`, { validate: isChanges }),
  { immediate: false },
)
async function refreshStatus() {
  await refreshWorkspace()
  if (statusError.value) throw statusError.value
  clearChanges()
}
const jobs = computed(() => connected.value ? changes.value?.listings ?? workspace.value?.jobs ?? [] : [])
const jobOf = (listingId: string) => jobs.value.find(job => job.listing_id === listingId)
const pending = computed(() => jobs.value.some(job => job.status === 'queued' || job.status === 'running'))
/** Changes that failed and are not yet asked for again. */
const failed = computed(() => jobs.value.filter(job => job.status === 'failed'))
/**
 * The failed changes Retry can ask for again: a sync of a listing still on the
 * account, a stop of a home that still exists. One that names neither would
 * refuse the whole batch, so it is left out and, alone, offers no Retry.
 */
const retryBatch = computed(() => {
  const imported = new Set(listings.value.flatMap(listing => listing.import.status === 'imported' ? [listing.import.product_id] : []))
  return {
    sync: failed.value.filter(job => job.action === 'sync' && listings.value.some(listing => listing.id === job.listing_id)),
    stop: failed.value.filter(job => job.action === 'stop' && job.product_id !== null && imported.has(job.product_id)),
  }
})

const connection = computed<IntegrationLeafConnection | null>(() => {
  const s = status.value
  if (!s || s.status === 'not_connected') return null
  return {
    name: 'Airbnb host account',
    connectedAt: s.connected_at,
    through: null,
    // Connected but not active yet on Channex's side is the host's wait, said on the account line.
    status: s.disconnect_error ? 'error' : s.status === 'connected' ? (s.channel_active ? 'active' : 'disabled') : null,
    lastError: s.disconnect_error ? `Disconnecting failed: ${s.disconnect_error}` : null,
    note: s.status === 'authorizing' ? 'Finishing Airbnb sign-in' : s.status === 'disconnecting' ? 'Disconnecting…' : null,
  }
})

// The checklist: what syncs today, plus syncs left part-way, which finish when applied.
const interrupted = (listing: AirbnbListing) => listing.import.status === 'imported' && isInterruptedStage(listing.import.stage)
const syncing = (listing: AirbnbListing) => listing.import.status === 'imported' && listing.import.syncing
const checked = ref<string[]>([])
watch(listings, value => { checked.value = value.filter(listing => syncing(listing) || interrupted(listing)).map(listing => listing.id) }, { immediate: true })

/** What the host entered for listings Airbnb left details out of, by listing id, and the details each listing reported. */
const entered = ref<Record<string, Record<string, string>>>({})
const details = ref<Record<string, AirbnbListingDetails>>({})
watch(() => workspace.value?.listing_details, value => { if (value) details.value = Object.fromEntries(value.map(detail => [detail.id, detail])) }, { immediate: true })
const needsDetails = (listing: AirbnbListing) => {
  const known = details.value[listing.id]
  return (listing.review_required || ownHome.value.includes(listing.id)) && known !== undefined && !entered.value[listing.id] && !assigned.value[listing.id]
    && known.missing_fields.length > 0
}

/** "Backup" in the title, or a title already used by an earlier listing on the account. */
const isBackup = (listing: AirbnbListing) => /backup/i.test(listing.title) || listings.value.find(other => other.title === listing.title)?.id !== listing.id
const fullSyncProduct = (listing: AirbnbListing) => entitled.value && canManage.value
  && listing.import.status === 'imported' && listing.import.stage === 'complete' && listing.import.syncing ? listing.import.product_id : null
const fullSyncStatus = ref<{ id: string; status: IntegrationLeafItem['status']; note: string } | null>(null)

const rows = computed<IntegrationLeafItem[]>(() => listings.value.map((listing) => {
  const job = jobOf(listing.id)
  const subtitle = [listing.city, listing.country_code].filter(Boolean).join(', ') || null
  const hint = isBackup(listing) ? 'Looks like a backup listing' : null
  const to = listing.import.status === 'imported' ? `/dashboard/${String(route.params.org_slug)}/products/${listing.import.product_id}` : undefined
  if (job && (job.status === 'queued' || job.status === 'running')) {
    const note = job.action === 'stop' ? 'Stopping sync…' : job.status === 'queued' ? 'Waiting to sync' : job.stage ? importStageTitle(job.stage) : 'Preparing your home…'
    return { id: listing.id, title: listing.title, subtitle, status: 'pending', note, to }
  }
  const home = syncedHomes.value.find(candidate => candidate.product_id === assigned.value[listing.id])
  const own = ownHome.value.includes(listing.id)
  const shares = home ? `Shares the calendar for ${home.internal_name}` : own ? 'Gets its own home' : null
  const choice = canUseExistingHome(listing) ? [{ id: home || own ? 'change_home' : 'use_existing_home', label: t(home || own ? 'cms_semantics.change_home' : 'cms_semantics.use_existing_home') }] : []
  const price = canManage.value && entitled.value && priceNote(listing) && !home && !own ? [{ id: 'price', label: t('cms.price') }] : []
  const actions = [...choice, ...price, ...(fullSyncProduct(listing) && !home && !own ? [{ id: 'full_sync', label: t('cms_semantics.sync_full_calendar') }] : [])]
  if (actions.some(action => action.id === 'full_sync') && fullSyncStatus.value?.id === listing.id) return { title: listing.title, subtitle, to, actions, ...fullSyncStatus.value }
  if (job?.status === 'failed') return { id: listing.id, title: listing.title, subtitle, status: 'attention', note: job.error!.message, to, actions }
  if (interrupted(listing)) return { id: listing.id, title: listing.title, subtitle, status: 'attention', note: 'Setup didn’t finish · it finishes when you apply', to }
  if (needsDetails(listing)) return { id: listing.id, title: listing.title, subtitle, status: 'not_syncing', note: hint, actions: [...choice, { id: 'add_details', label: t('cms.add_details') }] }
  return { id: listing.id, title: listing.title, subtitle, status: syncing(listing) ? 'syncing' : 'not_syncing', note: shares ?? (listing.import.status === 'imported' && listing.import.stage === 'draft' ? t('cms.draft') : priceNote(listing) ?? hint), to, actions }
}))

/** Listings whose details are still being read or asked for: nothing applies until each is settled. */
const resolving = ref(new Set<string>())
/** Where the listings stand, on the checklist's heading: a failed change first, then changes in progress, else how many sync. */
const itemsStatus = computed<IntegrationLeafItemsStatus | null>(() => {
  // A sync read that failed is the panel's error; a count the page cannot know is not shown.
  if (!connected.value || listingsPending.value || changesError.value) return null
  // The failure shown is one Retry can clear when there is one; otherwise the first, without Retry.
  const retryable = [...retryBatch.value.sync, ...retryBatch.value.stop]
  const firstFailed = retryable[0] ?? failed.value[0]
  if (firstFailed) return { get text() { return t('cms.needs_attention_value_1', { value_1: firstFailed.error!.message }) }, tone: 'warning', retryable: retryable.length > 0 }
  const running = jobs.value.filter(job => job.status === 'queued' || job.status === 'running').length
  if (running) return { get text() { return t('cms.updating_value_1', { value_1: itemsCount(integrationDefinition('airbnb', registryLocale.value).items!, running, registryLocale.value) }) }, tone: 'warning' }
  return { get text() { return t('cms.value_1_of_value_2_syncing', { value_1: listings.value.filter(syncing).length, value_2: listings.value.length }) } }
})

/** Checked listings that are not syncing yet, or whose sync setup stopped part-way, and have every detail the import asks for. */
const toSync = computed(() => listings.value.filter(listing => checked.value.includes(listing.id) && (!syncing(listing) || interrupted(listing) || assigned.value[listing.id] || ownHome.value.includes(listing.id)) && !needsDetails(listing)))
/** Syncing listings the host unchecked. */
const toStop = computed(() => listings.value.filter(listing => !checked.value.includes(listing.id) && syncing(listing)))
const applyLabel = computed(() => connected.value && !pending.value ? itemsApplyLabel(integrationDefinition('airbnb', registryLocale.value).items!, toSync.value.length, toStop.value.length, registryLocale.value) : null)

const starting = ref(false), applying = ref(false), disconnecting = ref(false)
const failure = ref('')
const panelError = computed(() => failure.value
  || (statusError.value ? getErrorMessage(statusError.value, t('cms.could_not_load_the_airbnb_connection')) : '')
  || (changesError.value ? getErrorMessage(changesError.value, t('cms.could_not_read_the_sync_s_progress')) : '')
  || integrations.failure.value)

/**
 * A listing Airbnb left details out of has them added before it stays
 * checked: its details are read the first time it is chosen, and the dialog
 * opens when any are missing. Closing the dialog unchecks it again.
 */
async function choose(id: string, chosen: boolean) {
  const listing = listings.value.find(candidate => candidate.id === id)
  if (!chosen || !listing || (!listing.review_required && !ownHome.value.includes(id)) || assigned.value[id]) return
  failure.value = ''
  resolving.value = new Set([...resolving.value, id])
  try {
    details.value[id] ??= await dashboardApi(`${api}/listings/${encodeURIComponent(id)}`, { validate: isDetails })
    // Unchecked while Airbnb was answering: the host's last word stands.
    if (!checked.value.includes(id)) return
    if (needsDetails(listing)) await addDetails(id)
  } catch (cause) {
    // A home chosen meanwhile needs none of this listing's own details: it stays chosen, and the failure is still said.
    failure.value = getErrorMessage(cause, t('cms.could_not_read_value_1_from_airbnb', { value_1: listing.title }))
    if (assigned.value[id]) return
    checked.value = checked.value.filter(value => value !== id)
  } finally {
    resolving.value = new Set([...resolving.value].filter(value => value !== id))
  }
}

let dialogQueue: Promise<unknown> = Promise.resolve()
/** Opens the listing's details dialog; true when the host finished it, false when they closed it. */
async function addDetails(id: string): Promise<boolean> {
  const listing = listings.value.find(candidate => candidate.id === id)
  const known = details.value[id]
  if (!listing || !known) return false
  resolving.value = new Set([...resolving.value, id])
  try {
    // One overlay, one dialog at a time: Select all asks for several listings' details in turn.
    const turn = dialogQueue.then(() => detailsDialog.open({
      listing: { title: listing.title, subtitle: [listing.city, listing.country_code].filter(Boolean).join(', ') || null },
      details: known,
      memberOptions: workspace.value?.member_options ?? [],
      entered: entered.value[id] ?? {},
    }))
    dialogQueue = turn.then(() => undefined, () => undefined)
    const values = await turn
    if (values) {
      entered.value[id] = values
      if (!checked.value.includes(id)) checked.value = [...checked.value, id]
    } else {
      checked.value = checked.value.filter(value => value !== id)
    }
    return values !== null
  } finally {
    resolving.value = new Set([...resolving.value].filter(value => value !== id))
  }
}

/** "Use existing home": the chosen home is held until the change applies; going back clears it. */
async function chooseHome(listing: AirbnbListing) {
  const own = ownHome.value.includes(listing.id)
  const chosen = await homeDialog.open({ listing: listing.title, homes: homesFor(listing), assigned: own ? 'own' : assigned.value[listing.id] ?? null, imported: listing.import.status === 'imported', shares: sharesHome(listing) })
  if (chosen === undefined) return
  const { [listing.id]: _previous, ...others } = assigned.value
  assigned.value = chosen === null || chosen === 'own' ? others : { ...others, [listing.id]: chosen }
  ownHome.value = chosen === 'own' ? [...new Set([...ownHome.value, listing.id])] : ownHome.value.filter(id => id !== listing.id)
  if (chosen !== null && !checked.value.includes(listing.id)) checked.value = [...checked.value, listing.id]
  // A new home of its own, or back to importing one: a checked listing needs the details Airbnb left out, as when it is first checked.
  if ((chosen === null || chosen === 'own') && checked.value.includes(listing.id)) await choose(listing.id, true)
}

/** A second listing's price against its home's, saved straight away. */
async function setPrice(listing: AirbnbListing) {
  if (listing.import.status !== 'imported') return
  const currency = syncedHomes.value.find(home => home.product_id === (listing.import as { product_id: string }).product_id)?.currency
  if (!currency) { failure.value = 'Could not read this listing’s home currency.'; return }
  const chosen = await priceDialog.open({ listing: listing.title, currency, adjustment: { price_adjustment_type: listing.import.price_adjustment_type, price_adjustment: listing.import.price_adjustment } })
  if (!chosen) return
  applying.value = true
  failure.value = ''
  try {
    await dashboardApi(`${api}/listings/${encodeURIComponent(listing.id)}`, { method: 'PATCH', body: chosen,
      validate: (value): value is ListingPriceAdjustment & { listing_id: string } => isRecord(value) && value.listing_id === listing.id })
    // The price is saved on its own; the checklist keeps the choices not yet applied.
    const choices = checked.value
    await refreshStatus()
    checked.value = choices.filter(id => listings.value.some(candidate => candidate.id === id))
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_set_the_price_of_value_1', { value_1: listing.title }))
  } finally {
    applying.value = false
  }
}

async function actOnListing(id: string, action: string) {
  if (applying.value || pending.value || disconnecting.value) return
  const listing = listings.value.find(candidate => candidate.id === id)
  if (!listing) return
  if (action === 'use_existing_home' || action === 'change_home') { await chooseHome(listing); return }
  if (action === 'add_details') { await addDetails(id); return }
  if (action === 'price') { await setPrice(listing); return }
  if (action !== 'full_sync') throw new Error(`Unsupported Airbnb listing action: ${action}`)
  const productId = fullSyncProduct(listing)
  if (!productId) return
  applying.value = true
  failure.value = ''
  fullSyncStatus.value = { id, status: 'pending', note: 'Sending calendar…' }
  try {
    const { channel_push: channel } = await dashboardApi(`${api}/imports/${encodeURIComponent(productId)}/calendar`, {
      method: 'POST',
      validate: (value): value is { product_id: string; channel_push: SuccessfulChannelPush } =>
        isRecord(value) && value.product_id === productId && value.channel_push !== null && isSuccessfulChannelPush(value.channel_push),
    })
    fullSyncStatus.value = { id, status: 'syncing', note: channel.state === 'pushed' ? 'Calendar sent to Channex.' : `Calendar sync queued. ${channel.detail}` }
  } catch (cause) {
    fullSyncStatus.value = { id, status: 'attention', note: getErrorMessage(cause, t('cms.could_not_sync_this_calendar')) }
  } finally {
    applying.value = false
  }
}

/** Hands the change to Blawby, then follows its progress until nothing is waiting. */
async function apply() {
  if (!applyLabel.value) return
  const sync = toSync.value.map(listing => ({ listing_id: listing.id, ...(assigned.value[listing.id] ? { product_id: assigned.value[listing.id] }
    : { ...(ownHome.value.includes(listing.id) ? { own_home: true as const } : {}), ...(entered.value[listing.id] ? { details: entered.value[listing.id] } : {}) }) }))
  const linking = toSync.value.some(listing => assigned.value[listing.id])
  const separating = toSync.value.some(listing => ownHome.value.includes(listing.id))
  if ((linking || separating) && !await confirmDialog.open({
    get title() { return linking ? t('cms.share_a_home_s_calendar') : t('cms.give_listings_their_own_home') },
    description: [
      linking ? 'Listings linked to an existing home share its calendar. If a listing already has a Blawby home, its reservations and conversations move to the selected home and the duplicate is removed from the calendar and website. A listing leaving a home it shares takes only its reservations that have not ended.' : '',
      separating ? 'A listing given its own home takes its reservations that have not ended, and those nights stay closed on the home it shared until each stay ends. Its past reservations stay with the home it shared.' : '',
    ].filter(Boolean).join(' '),
    confirmLabel: applyLabel.value, get cancelLabel() { return t('cms.cancel') },
  })) return
  return submitChanges({ sync, stop_listing_ids: toStop.value.map(listing => listing.id) })
}

async function submitChanges(body: SyncRequest) {
  if (applying.value || pending.value || disconnecting.value) return
  applying.value = true
  failure.value = ''
  try {
    changes.value = await dashboardApi(`${api}/sync`, { method: 'POST', body, validate: isChanges })
    follow()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_change_could_not_be_started'))
  } finally {
    applying.value = false
  }
}

/**
 * Asks again for every change that failed, as it was asked: the same listings
 * to sync, the same homes to stop. A listing Airbnb left details out of has
 * them asked for again first when the page no longer holds them (the status
 * read does not return what was sent), so the retry never drops them.
 */
async function retryFailed() {
  const batch = retryBatch.value
  if (!batch.sync.length && !batch.stop.length) return
  if (applying.value) return
  failure.value = ''
  applying.value = true
  try {
    for (const job of batch.sync) {
      // Listings may have been read again while an earlier dialog was open.
      const listing = listings.value.find(candidate => candidate.id === job.listing_id)
      if (!listing || (job.product_id && !job.own_home) || (listing.import.status !== 'not_imported' && !job.own_home)) continue
      // A page opened after the request was made holds no own-home choice; the failed job carries it.
      if (job.own_home && !ownHome.value.includes(listing.id)) ownHome.value = [...ownHome.value, listing.id]
      // A detail the server refused is corrected in the same dialog; details still held are otherwise sent as they are.
      if (entered.value[listing.id] && job.error?.code !== 'INVALID_DETAIL') continue
      try {
        details.value[listing.id] ??= await dashboardApi(`${api}/listings/${encodeURIComponent(listing.id)}`, { validate: isDetails })
      } catch (cause) {
        failure.value = getErrorMessage(cause, t('cms.could_not_read_value_1_from_airbnb', { value_1: listing.title }))
        return
      }
      if (!needsDetails(listing) && job.error?.code !== 'INVALID_DETAIL') continue
      // Closing the dialog, with or without earlier values held, means the host is not resubmitting.
      if (!await addDetails(listing.id)) return
    }
    // What is sent is the batch the host saw, as it stands now: a listing or home gone meanwhile is left out,
    // and a change that failed meanwhile waits for its own Retry, since its details were not asked for.
    const asked = { sync: new Set(batch.sync.map(job => job.listing_id)), stop: new Set(batch.stop.map(job => job.listing_id)) }
    const current = { sync: retryBatch.value.sync.filter(job => asked.sync.has(job.listing_id)), stop: retryBatch.value.stop.filter(job => asked.stop.has(job.listing_id)) }
    if (!current.sync.length && !current.stop.length) return
    changes.value = await dashboardApi(`${api}/sync`, {
      method: 'POST',
      body: {
        sync: current.sync.map(job => ({ listing_id: job.listing_id, ...(job.product_id && !job.own_home ? { product_id: job.product_id }
          : { ...(job.own_home ? { own_home: true as const } : {}), ...(entered.value[job.listing_id] ? { details: entered.value[job.listing_id] } : {}) }) })),
        stop_listing_ids: current.stop.map(job => job.listing_id),
      },
      validate: isChanges,
    })
    follow()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_change_could_not_be_started_again'))
  } finally {
    applying.value = false
  }
}

// The work continues on the server whether or not this page is open; while it runs, the checklist reads what syncs now every few seconds.
let timer: ReturnType<typeof setTimeout> | null = null
async function refreshSync() {
  await refreshChanges()
  if (changesError.value) throw changesError.value
  if (pending.value) return follow()
  // The first listing to sync activates the channel, which the account line reads from status.
  await Promise.all([refreshStatus(), integrations.refresh()])
  // What a listing now syncing was given is spent; a listing still waiting keeps what the host typed.
  entered.value = Object.fromEntries(Object.entries(entered.value).filter(([id]) => !listings.value.some(listing => listing.id === id && syncing(listing))))
  // A listing now on the home chosen for it has its choice spent; one whose change failed keeps it.
  assigned.value = Object.fromEntries(Object.entries(assigned.value).filter(([id, productId]) => !listings.value.some(listing => listing.id === id && listing.import.status === 'imported' && listing.import.product_id === productId)))
  // A listing now alone on its home has its own home.
  ownHome.value = ownHome.value.filter(id => listings.value.some(listing => listing.id === id && sharesHome(listing)))
}

function follow(delay = 3000) {
  if (timer) clearTimeout(timer)
  if (!pending.value) return
  timer = setTimeout(async () => {
    timer = null
    try {
      await refreshSync()
    } catch (cause) {
      failure.value = getErrorMessage(cause, t('cms.could_not_read_the_sync_s_progress'))
    }
  }, delay)
}
const realtime = useDashboardInvalidations()
watch(realtime.event, event => {
  if (event?.type === 'business.changed' || event?.type === 'stay.changed' || event?.type === 'nights.changed') follow(0)
})
onMounted(() => follow())
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })

async function startConnection() {
  starting.value = true
  failure.value = ''
  try {
    const started = await dashboardApi(`${api}/start?client=web`, { method: 'POST', validate: isStart })
    window.location.href = started.authorization_url
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_start_the_airbnb_connection'))
    starting.value = false
  }
}

onMounted(async () => {
  const { success, token, channel_id: channelId, ...rest } = route.query
  if (success === undefined && token === undefined && channelId === undefined) return
  await navigateTo({ path: route.path, query: rest }, { replace: true })
  if (success !== 'true' || typeof token !== 'string' || typeof channelId !== 'string') {
    failure.value = 'Airbnb didn’t authorize this connection.'
    return
  }
  try {
    await dashboardApi(`${api}/complete`, {
      method: 'POST', body: { token, channel_id: channelId },
      validate: (value: unknown): value is { connected: true } => isRecord(value) && value.connected === true,
    })
    await Promise.all([refreshStatus(), integrations.refresh()])
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_finish_the_airbnb_connection'))
  }
})

async function disconnect(account: AirbnbAccount & { channel_id: string }) {
  failure.value = ''
  try {
    const result = await dashboardApi(`${api}/disconnect`, {
      method: 'POST', body: { channel_id: account.channel_id, retry: Boolean(account.disconnect_error) }, validate: isDisconnect,
    })
    if (result.disconnected) await Promise.all([refreshStatus(), integrations.refresh()])
    else await watchDisconnect()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_disconnect_airbnb'))
    await refreshWorkspace()
  }
}

// Blawby disconnects in the background, between sync steps; the status reads not_connected when it is done,
// or connected again with the reason it failed. A page opened mid-disconnect follows it too.
let watching = false
async function watchDisconnect() {
  if (watching) return
  watching = true
  disconnecting.value = true
  try {
    for (let first = true; ; first = false) {
      if (!first) await new Promise(resolve => setTimeout(resolve, 2000))
      if (!watching) return
      await refreshStatus()
      if (!connectedAccounts.value.some(account => account.status === 'disconnecting')) break
    }
    await integrations.refresh()
    if (status.value?.disconnect_error) failure.value = `Disconnecting failed: ${status.value.disconnect_error}`
  } finally {
    watching = false
    disconnecting.value = false
  }
}
onMounted(() => {
  if (connectedAccounts.value.some(account => account.status === 'disconnecting')) watchDisconnect().catch((cause) => { failure.value = getErrorMessage(cause, t('cms.could_not_disconnect_airbnb')) })
})
onBeforeUnmount(() => { watching = false })

const { locale: registryLocale } = useI18n()
</script>
