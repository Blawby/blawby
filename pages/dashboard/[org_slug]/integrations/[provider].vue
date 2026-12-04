<template>
  <DashboardLeafPanel
    :id="`integration-${key}`"
    :icon="definition.logo"
    :title="definition.name"
    :back-to="managedAdsPath"
    :lead="managedAdsPath ? $t('cms.choose_the_account_billed_in_usd_that_you_want_chris_to_manage') : definition.purpose"
    :saving="saving"
    :disabled="!chosen"
    :error="failure || oauth?.error.value || integrations.failure.value || ''"
    :footer="Boolean(saveLabel)"
    :save-label="saveLabel"
    @save="save"
  >
    <!-- Vrbo: each home is authorised on its own in Channex's page, shown here until the host is done with it. -->
    <template v-if="homes">
      <IntegrationPlanLock v-if="homesData?.entitled === false" :name="definition.name" :plan="BUSINESS_PLAN_ID" />
      <p v-else-if="homesData && !homesData.homes.length">{{ $t('cms.add_a_home_in_catalog_then_return_here_to_connect_it_to') }}</p>
      <div v-else-if="setupUrl" class="space-y-4">
        <UButton color="neutral" variant="soft" :loading="closing" @click="closeSetup">{{ $t('cms.done_with_channex') }}</UButton>
        <iframe :src="setupUrl" class="min-h-[640px] w-full rounded-lg" :title="$t('cms.channex_vrbo_setup')" referrerpolicy="no-referrer" />
      </div>
      <IntegrationLeaf
        v-else-if="homesData"
        :integration="key"
        :state="homesState"
        :connect-label="null"
        :items="homeRows"
        :items-title="$t('cms.homes')"
        :items-status="homesStatus"
        :selectable="false"
        :busy-item="opening"
        :applying="opening !== null"
        @act="start"
      >
        <template #disconnect />
      </IntegrationLeaf>
    </template>

    <template v-else>
      <IntegrationPlanLock v-if="lockedPlan" :name="definition.name" :plan="lockedPlan" />
      <IntegrationLeaf
        v-if="canConfigure || connected"
        v-model:selected="selected"
        :integration="key"
        :state="state"
        :connection="account"
        :connecting="oauth!.linking.value"
        :disconnecting="disconnecting"
        :items="rows"
        :items-loading="canConfigure && listPending"
        :items-error="listFailure"
        :items-empty="$t('cms.this_account_has_no_value_1_to_choose_from', { value_1: definition.items!.plural })"
        :changeable="canConfigure && (state === 'choosing' || changeable)"
        :applying="saving"
        @connect="oauth!.connect(connector!.oauth.params)"
        @disconnect="disconnect"
      />
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">


import IntegrationLeaf, { type IntegrationLeafConnection, type IntegrationLeafItem, type IntegrationLeafItemsStatus, type IntegrationLeafState } from '~/components/dashboard/IntegrationLeaf.vue'
import IntegrationPlanLock from '~/components/dashboard/IntegrationPlanLock.vue'
import { authClient } from '~/lib/auth-client'
import { INTEGRATION_ADAPTERS, type IntegrationContext, type VrboHome } from '~/composables/integrationAdapters'
import { BUSINESS_PLAN_ID } from '~/shared/billing-model'
import { integrationDefinition, itemsCount, type IntegrationKey } from '~/shared/integrations'
import { integrationsKey } from '../integrations.vue'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


/*
  One leaf for every connection made through a linked account and one chosen
  item (Facebook, Instagram, Discord, Google Analytics, Search Console, Google
  Ads, Meta Ads) and for Vrbo's homes. What differs per provider is its
  adapter; what the host reads is its definition.value. A provider with no adapter
  is not a page here.
*/
definePageMeta({
  layout: 'dashboard',
  validate: route => typeof route.params.provider === 'string' && route.params.provider in INTEGRATION_ADAPTERS,
})

const route = useRoute()
const key = String(route.params.provider) as IntegrationKey
const adapter = INTEGRATION_ADAPTERS[key]!
const definition = computed(() => integrationDefinition(key, presentationLocale.value))
const integrations = inject(integrationsKey)!
const lockedPlan = computed(() => integrations.lockedPlan(key))
const canConfigure = computed(() => !definition.value.entitlement || Boolean(integrations.summary.value && !lockedPlan.value))
const dashboardApi = useDashboardApi()
const context = { organization_id: integrations.organizationId, api: `/api/organizations/${encodeURIComponent(integrations.organizationId)}/integrations/${key}`, fetch: dashboardApi }
const failure = ref('')
const saving = ref(false)

// ── A connection through a linked account ───────────────────────────────
const connector = adapter.kind === 'connection' ? adapter : null
const oauth = connector ? useIntegrationConnection(connector.oauth.provider, connector.oauth.scopes) : null
/** Managed ads chooses its Google Ads account here and returns to billing. */
const managedAdsPath = computed(() => key === 'google-ads' && route.query.service === 'managed-ads'
  ? `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/billing/managed-ads`
  : undefined)
const managed = computed(() => Boolean(managedAdsPath.value))
const connected = computed(() => connector && integrations.summary.value ? connector.connection(integrations.summary.value) : null)
const signedIn = computed(() => oauth?.accountId.value ?? null)
const state = computed<IntegrationLeafState>(() => managed.value
  ? signedIn.value ? 'choosing' : 'not_connected'
  : connected.value ? 'connected' : signedIn.value ? 'choosing' : 'not_connected')
// The server takes a new choice only through the changer's own linked account: a connection made through
// someone else's stays read-only here (managed ads always signs in first, so the account is the viewer's).
const session = authClient.useSession()
const viewersConnection = computed(() => Boolean(connected.value?.connected_through?.email) && connected.value?.connected_through?.email === session.value.data?.user.email)
const changeable = computed(() => Boolean(connector?.changeable({ managed: managed.value })) && (managed.value || viewersConnection.value))

// The list is read when there is something to choose: just signed in, or connected where the choice can change.
const { data: list, pending: listPending, error: listError } = await useAsyncData(
  () => `integration-${key}:${integrations.organizationId}:${state.value}:${signedIn.value ?? ''}:${managed.value ? 'managed' : ''}:${changeable.value}:${canConfigure.value}`,
  async () => canConfigure.value && connector && (state.value === 'choosing' || (state.value === 'connected' && changeable.value))
    ? await connector.choices({ ...context, account_id: state.value === 'choosing' ? signedIn.value : null, managed: managed.value } satisfies IntegrationContext)
    : null,
  // The key names the state, account, mode and whether the choice can change, so a change of any reads again.
  { server: !connector?.browser },
)
// What the provider reports about the connected item, said on its row.
const { data: problems, error: problemsError } = await useAsyncData(
  () => `integration-${key}-problems:${integrations.organizationId}:${connected.value?.target_id ?? ''}`,
  async () => connector?.problems && connected.value ? await connector.problems({ ...context, account_id: null, managed: false }) : null,
)
const listFailure = computed(() => canConfigure.value && listError.value ? getErrorMessage(listError.value, t('cms.could_not_load_value_1', { value_1: definition.value.name }))
  : problemsError.value ? getErrorMessage(problemsError.value, t('cms.could_not_check_the_value_1_connection', { value_1: definition.value.name }))
    : canConfigure.value ? list.value?.error ?? null : null)

const selected = ref<string[]>([])
watch([connected, list], ([connection, read]) => {
  selected.value = state.value === 'connected' && connection ? [connection.target_id]
    // One account to choose from (Instagram's own) is chosen for the host.
    : read?.choices.length === 1 && !read.choices[0]!.unavailable ? [read.choices[0]!.id] : []
}, { immediate: true })

/** The account section: who linked it, or who just signed in. */
const account = computed<IntegrationLeafConnection | null>(() => {
  const connection = connected.value
  if (state.value === 'connected' && connection) {
    const through = connection.connected_through
    return { name: through?.name || through?.email || connection.target_name, image: through?.image ?? null, connectedAt: connection.connected_at, through, status: problems.value ? 'error' : connection.status }
  }
  if (state.value !== 'choosing') return null
  // The provider's own account where its list names it (Instagram); otherwise the Blawby user who just signed in.
  const user = session.value.data?.user
  const signer = list.value?.account ?? (user ? { name: user.name || user.email, image: user.image ?? null } : null)
  return signer && { ...signer, connectedAt: null }
})

const rows = computed<IntegrationLeafItem[] | null>(() => {
  const connection = state.value === 'connected' ? connected.value : null
  const current: IntegrationLeafItem | null = connection ? {
    id: connection.target_id,
    title: connector?.target ? connector.target(connection.target_name) : connection.target_name,
    // Failing, or a problem the provider reports, needs attention; one not active yet is not in use. Only Google
    // Calendar records a status (organization_integrations_calendar_check): every other connection is null once made.
    status: connection.status === 'error' || problems.value ? 'attention' : connection.status === 'disabled' ? 'not_syncing' : 'syncing',
    note: connection.status === 'error' ? connection.last_error : problems.value,
  } : null
  if (!canConfigure.value || !list.value) return state.value === 'choosing' ? [] : current && [current]
  const choices = list.value.choices.map((choice): IntegrationLeafItem => choice.id === current?.id ? { ...current, title: choice.title, subtitle: choice.subtitle, image: choice.image } : {
    id: choice.id, title: choice.title, subtitle: choice.subtitle, image: choice.image,
    status: choice.unavailable ? 'unavailable' : state.value === 'choosing' ? 'available' : 'not_syncing',
    note: choice.unavailable,
  })
  // The connected item stays listed even when the provider no longer offers it.
  return current && !choices.some(choice => choice.id === current.id) ? [current, ...choices] : choices
})

const chosen = computed(() => list.value?.choices.find(choice => choice.id === selected.value[0] && !choice.unavailable) ?? null)
const saveLabel = computed(() => {
  if (!canConfigure.value || !connector || !list.value?.choices.length || list.value.error) return null
  if (state.value === 'connected' && (!changeable.value || selected.value[0] === connected.value?.target_id)) return null
  return managed.value ? t('cms.use_this_account') : t('cms.connect_this_value_1', { value_1: definition.value.items!.noun })
})

async function save() {
  const choice = chosen.value
  const accountId = state.value === 'choosing' ? signedIn.value : list.value?.account_id
  if (!canConfigure.value || !connector || !oauth || !choice || !accountId) return
  saving.value = true
  failure.value = ''
  try {
    await connector.select({ ...context, account_id: accountId, managed: managed.value }, choice, connected.value?.revision ?? null)
    await oauth.clear()
    await integrations.refresh()
    if (managedAdsPath.value) {
      clearNuxtData(`dashboard-services-requirements:${String(route.params.org_slug)}`)
      await navigateTo(managedAdsPath.value, { replace: true })
    }
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_connect_that_value_1', { value_1: definition.value.items!.noun }))
    // A refused change may be a stale revision: read the connection shown again.
    await integrations.refresh()
  } finally {
    saving.value = false
  }
}

const disconnecting = ref(false)
async function disconnect() {
  if (!oauth) return
  disconnecting.value = true
  failure.value = ''
  try {
    // Where the endpoint checks it, Disconnect names the revision of the connection this screen shows.
    const revision = connector?.revisioned ? connected.value?.revision : undefined
    await dashboardApi(`${context.api}/disconnect`, { method: 'POST', body: revision ? { revision } : undefined, validate: (value): value is { success: true } => isRecord(value) && value.success === true })
    await oauth.clear()
    await integrations.refresh()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_disconnect_value_1', { value_1: definition.value.name }))
    // A revision conflict means the connection changed: show the one there now.
    await integrations.refresh()
  } finally {
    disconnecting.value = false
  }
}

// ── Homes authorised one at a time (Vrbo) ───────────────────────────────
const homes = adapter.kind === 'homes' ? adapter : null
const { data: homesData, refresh: refreshHomes, error: homesError } = await useAsyncData(
  () => `integration-${key}-homes:${integrations.organizationId}`,
  async () => homes ? await homes.homes(context) : null,
)
watch(homesError, (cause) => { if (cause) failure.value = getErrorMessage(cause, t('cms.could_not_load_value_1', { value_1: definition.value.name })) }, { immediate: true })
const homesState = computed<IntegrationLeafState>(() => homesData.value?.homes.some(home => home.status !== 'not_connected') ? 'connected' : 'not_connected')
const homeRows = computed<IntegrationLeafItem[]>(() => (homesData.value?.homes ?? []).map((home: VrboHome) => ({
  id: home.product_id,
  title: home.name,
  image: home.image,
  status: home.status === 'connected' ? 'syncing' : home.status === 'needs_review' ? 'attention' : 'not_syncing',
  note: home.status === 'needs_review' ? 'Vrbo asked you to review this home in Channex.' : null,
  actions: [{ id: home.status === 'not_connected' ? 'connect_vrbo' : 'manage_in_channex', label: t(home.status === 'not_connected' ? 'cms_semantics.connect_vrbo' : 'cms_semantics.manage_in_channex') }],
})))
const homesStatus = computed<IntegrationLeafItemsStatus | null>(() => {
  const list = homesData.value?.homes ?? []
  const review = list.filter(home => home.status === 'needs_review').length
  if (review) return { get text() { return t('cms.value_1_value_2_review', { value_1: itemsCount(definition.value.items!, review, presentationLocale.value), value_2: review === 1 ? t('cms.needs') : t('cms.need') }) }, tone: 'warning' }
  const linked = list.filter(home => home.status === 'connected').length
  return linked ? { get text() { return t('cms.value_1_of_value_2_connected', { value_1: linked, value_2: itemsCount(definition.value.items!, list.length, presentationLocale.value) }) } } : null
})

const opening = ref<string | null>(null)
const setupUrl = ref<string | null>(null)
const setupHome = ref<string | null>(null)
const closing = ref(false)
/** Channex prepares a home's property before its page opens; Blawby asks again until it is ready. */
async function start(productId: string) {
  if (!homes) return
  opening.value = productId
  failure.value = ''
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      const url = await homes.start(context, productId)
      if (url) {
        setupHome.value = productId
        setupUrl.value = url
        return
      }
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    failure.value = 'Channex is still confirming the calendar. Try again to continue setup.'
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_open_channex_setup'))
  } finally {
    opening.value = null
  }
}

async function closeSetup() {
  if (!homes || setupHome.value === null) return
  closing.value = true
  failure.value = ''
  try {
    await homes.complete(context, setupHome.value)
    setupUrl.value = null
    setupHome.value = null
    await refreshHomes()
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.could_not_verify_the_updated_channex_connection'))
  } finally {
    closing.value = false
  }
}
</script>
