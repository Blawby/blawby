<template>
  <div class="space-y-8">
    <!-- A row's picture, name, state and note: square for listings and homes, round for accounts and Pages. -->
    <DefineRow v-slot="{ item }: { item: IntegrationLeafItem }">
      <span class="flex min-w-0 flex-1 items-center gap-3.5">
        <UAvatar :src="item.image ?? undefined" :alt="item.title" aria-hidden="true" :ui="{ root: ['size-11 shrink-0 text-base', one ? '' : 'rounded-lg'].join(' ') }" />
        <span class="min-w-0 flex-1">
          <span :id="`integration-item-title-${item.id}`" class="block break-words font-medium text-highlighted">{{ item.title }}</span>
          <span v-if="item.subtitle" class="block text-sm text-muted">{{ item.subtitle }}</span>
          <span class="flex items-center gap-1.5 text-sm text-muted"><span class="size-2 shrink-0 rounded-full" :class="statusDot(item.status)" aria-hidden="true" />{{ statusLabel(item.status) }}</span>
          <span v-if="item.note" class="block text-sm" :class="item.status === 'attention' ? 'text-error' : 'text-muted'">{{ item.note }}</span>
        </span>
      </span>
    </DefineRow>

    <!-- Before anything is connected: what the connection gets the business, each line tied to something Blawby does with it. -->
    <section v-if="state === 'not_connected'" class="space-y-4">
      <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.what_you_get') }}</h2>
      <ul class="space-y-4">
        <li v-for="gain in definition.gains" :key="gain.title" class="flex items-start gap-3.5">
          <UIcon :name="gain.icon" class="size-6 shrink-0 text-highlighted" aria-hidden="true" />
          <div>
            <p class="font-medium text-highlighted">{{ gain.title }}</p>
            <p class="text-[15px] text-muted">{{ gain.text }}</p>
          </div>
        </li>
      </ul>
    </section>

    <slot />

    <!-- The account: whose account this is, its picture, and the state the host would act on. -->
    <slot v-if="connection" name="account">
      <section class="space-y-3.5">
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.account') }}</h2>
        <div class="flex items-center gap-3.5">
          <UAvatar :src="connection.image ?? undefined" :alt="connection.name" aria-hidden="true" :ui="{ root: 'size-14 text-xl' }" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-[17px] font-semibold text-highlighted">{{ connection.name }}</p>
            <p class="text-sm text-muted">
              <template v-if="state === 'choosing'">{{ $t('cms.signed_in_just_now_choose_below_to_finish') }}</template>
              <template v-else>
                <template v-if="connection.through?.email">{{ $t('cms.linked_by_value_1', { value_1: connection.through.email }) }} </template>
                <template v-if="connectedOn">{{ $t('cms.connected_value_1', { value_1: connectedOn }) }} </template>
                <span :class="accountState.tone === 'warning' ? 'text-warning' : ''">{{ accountState.label }}</span>
              </template>
            </p>
            <p v-if="connection.status === 'error' && connection.lastError" class="mt-1 text-sm text-warning">{{ connection.lastError }}</p>
          </div>
        </div>
      </section>
    </slot>

    <!-- The provider's items that map to ours: chosen here, each with its picture and where it stands. -->
    <section v-if="definition.items && items" class="space-y-3.5">
      <div>
        <h2 class="text-lg font-semibold text-highlighted">{{ itemsTitle ?? defaultItemsTitle }}</h2>
        <p v-if="itemsLead" class="mt-1 text-sm text-muted">{{ itemsLead }}</p>
        <!-- Where the items stand: a failed change, changes in progress, or how many sync. Retry sits with the items it retries. -->
        <div v-if="itemsStatus" class="mt-1 flex flex-wrap items-center gap-3.5">
          <p class="text-sm" :class="itemsStatus.tone === 'warning' ? 'text-warning' : 'text-muted'" data-testid="integration-items-status">{{ itemsStatus.text }}</p>
          <UButton v-if="itemsStatus.retryable" color="neutral" variant="soft" size="sm" :loading="applying" data-testid="integration-retry" @click="emit('retryFailed')">{{ $t('cms.retry') }}</UButton>
        </div>
      </div>

      <DashboardContentLoading v-if="itemsLoading" :label="$t('cms.finding_your_value_1', { value_1: definition.items.plural })" />
      <DashboardEmptyState v-else-if="itemsError" :failure="itemsError" :title="$t('cms.connection_could_not_be_loaded')" :description="itemsError" />
      <p v-else-if="!items.length" class="text-sm text-muted">{{ itemsEmpty }}</p>

      <!-- Rows that each act on their own (a Vrbo home): no choice, a button per row. -->
      <div v-else-if="!selectable" class="divide-y divide-default">
        <div v-for="item in items" :key="item.id" class="flex items-center gap-3.5 py-3.5" :data-testid="`integration-item-${item.id}`">
          <ReuseRow :item="item" />
          <UButton v-for="action in item.actions ?? []" :key="action.id" color="neutral" variant="soft" class="shrink-0" :loading="busyItem === item.id" :disabled="applying" @click="emit('act', item.id, action.id)">{{ action.label }}</UButton>
        </div>
      </div>

      <template v-else-if="definition.items.selection === 'many'">
        <div class="flex items-center gap-3.5">
          <UButton color="neutral" variant="soft" size="sm" :disabled="applying" data-testid="integration-select-all" @click="selectAll">{{ allSelected ? $t('cms.select_none') : $t('cms.select_all') }}</UButton>
          <span class="text-sm text-muted">{{ $t('cms.value_1_of_value_2_selected', { value_1: selected.length, value_2: items.length }) }}</span>
        </div>
        <div class="divide-y divide-default">
          <div v-for="item in items" :key="item.id" class="flex items-center gap-3.5" :data-testid="`integration-item-${item.id}`">
            <UCheckbox
              :model-value="selected.includes(item.id)"
              :disabled="applying || !choosable(item)"
              color="neutral"
              indicator="end"
              class="min-w-0 flex-1"
              :ui="{ root: 'items-center py-3.5', container: 'h-auto', wrapper: 'min-w-0 flex-1 me-3.5', label: 'flex items-center gap-3.5 font-normal' }"
              @update:model-value="toggle(item.id, $event === true)"
            >
              <template #label><ReuseRow :item="item" /></template>
            </UCheckbox>
            <div v-if="item.actions?.length" class="flex max-w-[45%] shrink-0 flex-col items-end gap-1 xl:flex-row xl:flex-wrap xl:items-center xl:justify-end">
              <UButton v-for="action in item.actions" :key="action.id" :to="action.to" color="neutral" :variant="action.variant ?? 'soft'" size="sm" class="max-w-full whitespace-normal text-end" :aria-describedby="`integration-item-title-${item.id}`" :disabled="applying" @click="!action.to && emit('act', item.id, action.id)">{{ action.label }}</UButton>
            </div>
            <NuxtLink v-if="item.to" :to="item.to" class="group -me-1 flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-elevated" :aria-label="$t('cms.open_value_1', { value_1: item.title })">
              <UIcon name="i-lucide-chevron-right" class="size-5 text-muted transition-transform group-hover:translate-x-0.5" />
            </NuxtLink>
          </div>
        </div>
      </template>

      <URadioGroup
        v-else
        :model-value="selected[0]"
        :items="items.map(item => ({ value: item.id, label: item.title, disabled: !changeable || !choosable(item) }))"
        color="neutral"
        indicator="end"
        :disabled="applying"
        :ui="{ fieldset: 'gap-y-0 divide-y divide-default', item: 'items-center py-3.5', container: 'h-auto', wrapper: 'min-w-0 me-3.5', label: 'flex items-center gap-3.5 font-normal' }"
        @update:model-value="value => selected = [String(value)]"
      >
        <template #label="{ item: choice }"><span class="flex min-w-0 flex-1" :data-testid="`integration-item-${choice.value}`"><ReuseRow :item="itemById(choice.value)!" /></span></template>
      </URadioGroup>

      <!-- Signed in with an account that has nothing it can choose (none listed, or every row says why not): sign in with another. -->
      <UButton v-if="state === 'choosing' && buttonLabel && !itemsLoading && (itemsError || !items.some(choosable))" color="neutral" variant="link" class="px-0 font-semibold text-highlighted underline underline-offset-4" :loading="connecting" @click="emit('connect')">{{ $t('cms.use_another_account') }}</UButton>
    </section>

    <!-- The one approval line: what the provider asks for, under the one button. -->
    <section v-if="state === 'not_connected'" class="space-y-3.5">
      <UButton v-if="buttonLabel" size="xl" block :loading="connecting" @click="emit('connect')">{{ buttonLabel }}</UButton>
      <p class="text-sm text-muted">{{ definition.asks }}<template v-if="buttonLabel"> {{ $t('cms.you_can_disconnect_any_time') }}</template></p>
    </section>

    <slot v-if="state === 'connected'" name="connected" />

    <slot v-if="state === 'connected' && showDisconnect" name="disconnect">
      <div>
        <UButton color="neutral" variant="link" class="px-0 font-semibold text-highlighted underline underline-offset-4" :loading="disconnecting" :disabled="applying" @click="emit('disconnect')">{{ $t('cms.disconnect_value_1', { value_1: integrationShortName(definition) }) }}</UButton>
      </div>
    </slot>
  </div>
</template>

<script setup lang="ts">


import { createReusableTemplate } from '@vueuse/core'
import { integrationDefinition, integrationShortName, type IntegrationKey } from '~/shared/integrations'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


/*
  The one connection leaf, drawn the way Airbnb draws a settings page: no
  boxes, section headings, rows parted by one hairline, a picture on every
  row. Not connected, it says what the connection gets the business, offers
  the one button and what the provider will ask to approve. Signed in or
  connected, it shows the account with its picture, then the provider's items
  that map to ours — a checklist for a `many` integration, a radio list for
  `one` — and Disconnect as a text link. The page owns the data and the apply
  action (the panel's save bar); the leaf owns how it reads.
*/
export interface IntegrationLeafConnection {
  name: string
  image?: string | null
  /** Null while the provider has not finished connecting. */
  connectedAt: string | null
  /** The Blawby user who linked the account. */
  through?: { email: string | null; name: string | null } | null
  /** Active, not active yet (disabled), or failing; null while the provider has not finished connecting. */
  status?: 'active' | 'disabled' | 'error' | null
  lastError?: string | null
  /** Where a connection with no status yet stands: "Finishing sign-in". */
  note?: string | null
}

/** Where the items stand, on the heading the host acts from. */
export interface IntegrationLeafItemsStatus {
  text: string
  tone?: 'warning'
  /** Offers Retry beside the text; the page retries. */
  retryable?: boolean
}

/** `available`: offered to choose; `unavailable`: listed with the reason it cannot be chosen in its note. */
export type IntegrationLeafItemStatus = 'syncing' | 'not_syncing' | 'available' | 'unavailable' | 'attention' | 'pending'

export interface IntegrationLeafItem {
  id: string
  title: string
  subtitle?: string | null
  /** The provider's picture for it — a Page picture, a server icon, a home's photo — else its initials. */
  image?: string | null
  status: IntegrationLeafItemStatus
  /** One line under the status: what a pending item is doing, why one needs attention or cannot be chosen. */
  note?: string | null
  /** Its detail here, when it has one: an imported listing's home. */
  to?: string
  /** Steps the host takes on this row, each emitted through `act` with its label. */
  actions?: Array<{ id: string; label: string; variant?: 'outline'; to?: string }>
}

export type IntegrationLeafState = 'not_connected' | 'choosing' | 'connected'

// Each organization has one connection per provider. Disconnect before connecting again.
const props = withDefaults(defineProps<{
  integration: IntegrationKey
  state: IntegrationLeafState
  /** The account section: the linked account, or the one just signed in while choosing. */
  connection?: IntegrationLeafConnection | null
  /** The one button before anything is connected; null where each row connects itself. */
  connectLabel?: string | null
  connecting?: boolean
  disconnecting?: boolean
  showDisconnect?: boolean
  items?: IntegrationLeafItem[] | null
  itemsStatus?: IntegrationLeafItemsStatus | null
  itemsTitle?: string
  itemsLead?: string
  itemsLoading?: boolean
  itemsError?: string | null
  itemsEmpty?: string
  /** Rows are chosen with a checkbox or radio; off where each row carries its own button. */
  selectable?: boolean
  /** A connected `one` integration whose choice can be changed here; read-only otherwise. */
  changeable?: boolean
  /** The row whose own action is running. */
  busyItem?: string | null
  /** While a change applies, the list is read-only. */
  applying?: boolean
}>(), { connection: null, connectLabel: undefined, connecting: false, disconnecting: false, showDisconnect: true, items: null, itemsStatus: null, itemsTitle: undefined, itemsLead: '', itemsLoading: false, itemsError: null, itemsEmpty: 'Nothing to choose from yet.', selectable: true, changeable: true, busyItem: null, applying: false })

/** The ids the host has chosen; the page compares them with what is in use today. */
const selected = defineModel<string[]>('selected', { default: () => [] })

const emit = defineEmits<{
  connect: []
  disconnect: []
  /** The page asks for the failed changes again. */
  retryFailed: []
  /** A row's own step: the host presses one of its actions and the page decides what it opens. */
  act: [id: string, action: string]
  /** A row is being checked; the page may need the item's details before it stays checked. */
  choose: [id: string, chosen: boolean]
}>()

const definition = computed(() => integrationDefinition(props.integration, presentationLocale.value))
const buttonLabel = computed(() => props.connectLabel === undefined ? t('cms.connect_value_1', { value_1: integrationShortName(definition.value) }) : props.connectLabel)
const connectedOn = computed(() => props.connection?.connectedAt
  ? new Date(props.connection.connectedAt).toLocaleDateString(presentationLocale.value, { dateStyle: 'medium' })
  : '')
const accountState = computed<{ label: string; tone?: 'warning' }>(() => {
  switch (props.connection?.status) {
    case 'active': return { get label() { return t('cms.active') } }
    case 'disabled': return { get label() { return t('cms.not_active_yet') }, tone: 'warning' }
    case 'error': return { get label() { return t('cms.needs_attention') }, tone: 'warning' }
    // A connection that reports no status of its own is established once it has a date; a note says where one still connecting stands.
    default: return props.connection?.note ? { label: props.connection.note, tone: 'warning' } : { get label() { return t('cms.active') } }
  }
})
/** "Which Page is this business?" while choosing; the plural noun once connected. */
const defaultItemsTitle = computed(() => {
  const { noun, plural, selection } = definition.value.items!
  if (props.state === 'choosing') return selection === 'many' ? t('cms.which_value_1_are_this_business', { value_1: plural }) : t('cms.which_value_1_is_this_business', { value_1: noun })
  const heading = selection === 'many' ? plural : noun
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`
})

const one = computed(() => definition.value.items?.selection === 'one')
const statusLabel = (status: IntegrationLeafItemStatus) => ({
  syncing: one.value ? 'In use' : 'Syncing', not_syncing: one.value ? 'Not connected' : 'Not syncing',
  available: 'Available', unavailable: 'Can’t be chosen', attention: 'Needs attention', pending: 'Updating…',
})[status]
const statusDot = (status: IntegrationLeafItemStatus) => ({ syncing: 'bg-success', attention: 'bg-error', pending: 'bg-warning' } as Partial<Record<IntegrationLeafItemStatus, string>>)[status] ?? 'bg-(--ui-text-dimmed)'
const [DefineRow, ReuseRow] = createReusableTemplate<{ item: IntegrationLeafItem }>()

/** A row the host can pick now: not mid-change, not one the provider refuses. */
const choosable = (item: IntegrationLeafItem) => item.status !== 'pending' && item.status !== 'unavailable'
const itemById = (id: unknown) => props.items?.find(item => item.id === id)
const allSelected = computed(() => Boolean(props.items?.length) && props.items!.every(item => selected.value.includes(item.id)))

function toggle(id: string, chosen: boolean) {
  selected.value = chosen ? [...new Set([...selected.value, id])] : selected.value.filter(value => value !== id)
  emit('choose', id, chosen)
}

function selectAll() {
  const ids = props.items?.map(item => item.id) ?? []
  if (allSelected.value) {
    selected.value = []
    for (const id of ids) emit('choose', id, false)
  } else {
    const missing = ids.filter(id => !selected.value.includes(id))
    selected.value = ids
    for (const id of missing) emit('choose', id, true)
  }
}
</script>
