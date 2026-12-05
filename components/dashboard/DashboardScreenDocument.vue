<template>
  <div class="dashboard-themed space-y-(--document-gap)" :style="style">
    <UAlert v-for="issue in document.issues" :key="issue.group" color="error" variant="soft" :title="issue.title" :description="issue.detail" />
    <UAlert v-if="actionError" color="error" variant="soft" :description="actionError" />
    <div v-if="document.toolbar?.length" class="flex flex-wrap justify-end gap-2">
      <!-- In-place steps (previous, today, next) are the calendar's round ghost controls; a stepping chevron is named by its label. -->
      <UButton v-for="item in document.toolbar" :key="item.id" :label="item.replace && item.icon ? undefined : item.label" :aria-label="item.label"
        :icon="item.icon" :to="item.to" :replace="item.replace" :square="Boolean(item.replace && item.icon)"
        color="neutral" :variant="item.replace ? 'ghost' : 'soft'" :class="item.replace ? 'h-10 rounded-full' : undefined"
        :data-testid="`catalog-${item.id}`" @click="item.action && act(item.id)" />
    </div>
    <nav v-if="document.filter_label && linkedFilters.length" class="flex flex-wrap gap-2" :aria-label="document.filter_label">
      <UButton v-for="filter in linkedFilters" :key="filter.value" :label="filter.label" :to="filter.to"
        color="neutral" :variant="document.active_filter === filter.value ? 'solid' : 'soft'" :aria-current="document.active_filter === filter.value ? 'page' : undefined" />
    </nav>
    <section v-if="document.intro" class="space-y-3" data-testid="first-home-setup">
      <h2 v-if="document.intro.title" class="text-2xl font-semibold">{{ document.intro.title }}</h2>
      <div class="grid gap-3 sm:grid-cols-2">
        <DashboardSurface v-for="choice in document.intro.rows" :key="choice.id" :as="NuxtLink" :to="choice.to" :presentation="document.presentation">
          <UIcon v-if="choice.icon" :name="choice.icon" class="mb-3 size-7" />
          <span class="block font-semibold">{{ choice.label }}</span><span v-if="choice.summary" class="text-sm text-muted">{{ choice.summary }}</span>
        </DashboardSurface>
      </div>
    </section>
    <UInput v-if="document.search" v-model="query" type="search" :aria-label="document.search.label" :placeholder="document.search.label" />
    <OrganizationLocationSelector v-if="document.card_layout && tiles.length" data-testid="catalog-grid" :items="tiles" :active-item="activeItem"
      :image-ratio="document.card_layout.image_ratio" :missing-image-label="document.card_layout.missing_image_label" :missing-image-hint="document.card_layout.missing_image_hint" />
    <p v-else-if="document.search && query.trim() && document.cards?.length" role="status">{{ document.search.empty_label }}</p>
    <DashboardDocumentCards v-if="!document.card_layout && (document.cards?.length || document.install_prompt)" :document="document" />
    <slot v-if="document.date_grid" name="date-grid" :grid="document.date_grid">
      <DashboardDateGrid :grid="document.date_grid" />
    </slot>
    <DashboardDeviceNotifications v-if="document.notification_control" :control="document.notification_control" />
    <URadioGroup v-if="document.selection === 'single'" v-model="selectedAppearance"
      :legend="document.selection_label" :items="appearanceOptions" value-key="value" variant="card" />
    <div v-if="toggleFields.length">
      <SettingRow
        v-for="field in toggleFields"
        :key="field.key"
        :model-value="draft[field.key] === 'true'"
        :label="field.label"
        :description="field.hint"
        :disabled="field.disabled || saving"
        @update:model-value="value => { draft[field.key] = String(value) }"
      />
    </div>
    <div v-if="catalogForm && documentFields.length" class="space-y-(--document-gap)">
      <UFormField v-for="field in documentFields" :key="field.key" :label="field.label" :hint="field.hint" :required="!field.optional">
        <p v-if="field.max_length && field.remaining_label" class="mb-2 text-sm font-semibold text-muted">
          {{ field.max_length - (draft[field.key]?.length ?? 0) }}/{{ field.max_length }} {{ field.remaining_label }}
        </p>
        <UInputTags v-if="field.kind === 'tags'" v-model="draftLists[field.key]" :aria-label="field.label" :placeholder="field.placeholder"
          :max="field.max_items" delimiter="," add-on-blur add-on-paste class="w-full" :disabled="saving || field.disabled" />
        <UTextarea v-else-if="field.kind === 'textarea'" v-model="draft[field.key]" :aria-label="field.label" :maxlength="field.max_length"
          autoresize :rows="1" class="w-full" :disabled="saving || field.disabled" />
        <USelect v-else-if="field.kind === 'select'" v-model="draft[field.key]" :aria-label="field.label" :items="field.choices"
          class="w-full" :disabled="saving || field.disabled" />
        <URadioGroup v-else-if="field.kind === 'radio'" v-model="draft[field.key]" :aria-label="field.label" :items="field.choices"
          variant="card" indicator="hidden" :disabled="saving || field.disabled" />
        <UInput v-else v-model="draft[field.key]" :aria-label="field.label" :maxlength="field.max_length" class="w-full"
          :type="field.kind === 'url' ? 'url' : 'text'" :placeholder="field.placeholder" :disabled="saving || field.disabled" />
      </UFormField>
    </div>
    <div v-else-if="documentFields.length">
      <DashboardDocumentField v-for="field in documentFields" :key="field.key" :field="field" :image-size="document.image_size"
        :open="openField === field.key" @toggle="openField = openField === field.key ? null : field.key"
        @saved="fieldSaved(field.key)" />
    </div>
    <DashboardCoverPhotoField v-if="document.media_edit" :organization-id="document.media_edit.organization_id"
      :model-value="document.media_edit.asset_id" :preview-url="document.media_edit.preview_url" :preview-alt="document.media_edit.preview_alt"
      :title="document.media_edit.title" :empty-label="document.media_edit.upload_label"
      :change-label="document.media_edit.upload_label" :remove-label="document.media_edit.remove_label" @update:model-value="saveMedia" />
    <DashboardResourceLocalization v-if="document.localization" :organization-id="document.localization.organization_id"
      :resource-type="document.localization.resource_type" :resource-id="document.localization.resource_id"
      :resource-label="document.localization.resource_label" :fields="document.localization.fields"
      :language-settings-path="document.localization.settings_path" />
    <UButton v-if="document.edit_label && document.done_label" color="neutral" variant="outline"
      :label="editing ? document.done_label : document.edit_label" @click="editing = !editing" />
    <DashboardEmptyState v-if="empty && !document.intro && !document.cards?.length" :title="document.empty_title"
      :illustration="document.empty_illustration" :size="document.empty_image_size" />
    <EditorNavigationList
      v-if="groups.length && !document.selection"
      :groups="groups"
      :variant="document.row_style"
      :active-item="activeItem"
      :presentation="document.presentation"
      @act="act"
    />
    <DashboardDocumentList v-for="group in editableLists" :key="group.id" :group="group"
      :rows="document.rows.filter(row => row.group === group.id)" :image-size="document.image_size" @saved="emit('saved')" />
    <UButton v-if="document.primary_action && !editing" color="neutral" variant="soft"
      :label="document.primary_action.label" :icon="document.primary_action.icon" :to="document.primary_action.to" />
    <section v-for="link in document.link_cards" :key="link.id" class="space-y-2" data-testid="product-public-link">
      <h2 class="text-sm font-semibold text-highlighted">{{ link.title }}</h2>
      <p class="select-all break-all rounded-lg bg-elevated px-3 py-2 text-sm">{{ link.url }}</p>
      <div class="flex flex-wrap gap-2">
        <UButton :to="link.url" target="_blank" rel="noopener noreferrer" :label="link.open_label" icon="i-lucide-external-link" color="neutral" variant="soft" />
        <UButton :label="copiedLink === link.id ? link.copied_label : link.copy_label" icon="i-lucide-copy" color="neutral" variant="soft" @click="copyLink(link)" />
      </div>
      <p v-if="copyFailure === link.id" role="alert" class="text-sm text-error">{{ link.copy_error }}</p>
    </section>
    <DashboardListItemDialog v-if="listAction" v-model:open="listActionOpen" :title="listAction.title"
      :save-label="listAction.save_label" :saving="Boolean(pendingAction)" :save-disabled="!listTarget"
      :error="actionError" @save="saveSelectedList">
      <UFormField :label="listAction.labels.select_target">
        <URadioGroup v-if="listTargets.length" v-model="listTarget" :items="listTargets" variant="card" :disabled="Boolean(pendingAction)" />
        <p v-else>{{ listAction.labels.empty }}</p>
      </UFormField>
      <UButton v-if="actionError && listAction.labels.use_current" :label="listAction.labels.use_current" color="neutral" variant="soft"
        :disabled="Boolean(pendingAction)" @click="refreshList" />
    </DashboardListItemDialog>
    <section v-if="activation" class="space-y-3 rounded-xl border border-default p-4" role="group" :aria-label="activation.review.title">
      <h2 class="font-semibold">{{ activation.review.title }}</h2>
      <p>{{ activation.review.detail }}</p>
      <ul><li v-for="target in activation.action.targets" :key="target.product_id">{{ target.label }}</li></ul>
      <div class="flex flex-wrap gap-3">
        <UButton color="neutral" variant="ghost" :label="activation.review.cancel_label" :disabled="confirming" @click="activation = null" />
        <UButton v-if="activation.review.billing_label" :label="activation.review.billing_label" :to="activation.action.billing_to" />
        <UButton v-if="activation.review.submit_label" :label="activation.review.submit_label" :loading="confirming" @click="activateHomes" />
      </div>
    </section>
    <section v-if="invitation" class="space-y-4 rounded-xl border border-default p-4" role="group" :aria-label="invitation.label">
      <UFormField :label="invitation.input_label">
        <UInput v-model="invitationInput" type="url" class="w-full" @keydown.enter="joinInvitation" />
      </UFormField>
      <UAlert v-if="invitationError" color="error" :description="invitationError" />
      <div class="flex gap-3">
        <UButton color="neutral" variant="ghost" :label="invitation.cancel_label" @click="invitation = null" />
        <UButton :label="invitation.submit_label" :disabled="!invitationInput.trim()" @click="joinInvitation" />
      </div>
    </section>
    <UButton v-if="remaining && document.more_label" color="neutral" variant="soft" size="lg"
      class="w-full justify-center" :label="document.more_label" @click="shown += document.page_size ?? 0" />
    <footer v-if="document.footer_links?.length" class="flex flex-wrap justify-center gap-(--document-gap) text-sm">
      <NuxtLink v-for="link in document.footer_links" :key="link.to" :to="link.to" class="underline" :external="true">{{ link.label }}</NuxtLink>
    </footer>
    <section v-if="confirmation" class="space-y-4 rounded-xl border border-default p-4"
      role="group" :aria-label="confirmation.label">
      <h2 class="font-semibold text-highlighted">{{ confirmation.kind === 'sign_out' ? confirmation.confirmation : confirmation.label }}</h2>
      <template v-if="confirmation.kind !== 'sign_out'">
        <p class="text-sm text-muted">{{ confirmation.confirmation }}</p>
        <UButton v-if="confirmation.kind === 'delete_account' && confirmation.apple_help" :to="confirmation.apple_help.to" :label="confirmation.apple_help.label"
          variant="link" target="_blank" rel="noopener noreferrer" />
        <UFormField v-if="confirmation.kind === 'delete_account' && confirmation.requires_password" :label="confirmation.password_label">
          <UInput v-model="password" type="password" autocomplete="current-password" class="w-full" :disabled="confirming" />
        </UFormField>
        <UFormField :label="confirmation.confirmation_label">
          <UInput v-model="confirmationInput" class="w-full" :disabled="confirming" />
        </UFormField>
      </template>
      <UAlert v-if="confirmationError" color="error" :description="confirmationError" />
      <div class="flex flex-wrap gap-3">
        <UButton color="neutral" variant="ghost" :label="confirmation.cancel_label" :disabled="confirming" @click="confirmation = null" />
        <UButton :color="confirmation.kind === 'sign_out' ? 'primary' : 'error'" :label="confirmation.label"
          :disabled="!confirmed"
          :loading="confirming" @click="confirmAction" />
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import DashboardDateGrid from './DashboardDateGrid.vue'
import OrganizationLocationSelector, { type OrganizationLocationSelectorItem } from '~/components/dashboard/OrganizationLocationSelector.vue'
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { authClient } from '~/lib/auth-client'
import { dashboardThemeStyle } from '~/shared/dashboard-presentation'
import { activationReviewSchema, type ActivationReview, type CatalogListEdit, type CatalogScreenAction, type CatalogScreenDocument } from '~/shared/catalog-screen'
import DashboardDeviceNotifications from '~/components/dashboard/DashboardDeviceNotifications.vue'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import DashboardDocumentCards from '~/components/dashboard/DashboardDocumentCards.vue'
import { writeCatalogListEdit } from '~/composables/catalogListWrite'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import DashboardDocumentList from '~/components/dashboard/DashboardDocumentList.vue'
import DashboardConfirmDialog from '~/components/dashboard/DashboardConfirmDialog.vue'
import DashboardCoverPhotoField from '~/components/dashboard/DashboardCoverPhotoField.vue'
import DashboardResourceLocalization from '~/components/dashboard/DashboardResourceLocalization.vue'
import DashboardDocumentField from '~/components/dashboard/DashboardDocumentField.vue'
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { ACCOUNT_NOTIFICATIONS_SCREEN_KEY, ACCOUNT_SETTINGS_SCREEN_KEY } from '~/shared/account-screen'

const props = defineProps<{
  document: CatalogScreenDocument
  activeItem?: string | null
  reloadOnSave?: () => Promise<unknown>
}>()
const emit = defineEmits<{ saved: [to?: string] }>()
const NuxtLink = resolveComponent('NuxtLink')
const query = ref('')
watch(() => props.document, () => { query.value = '' })
const tiles = computed<OrganizationLocationSelectorItem[]>(() => {
  if (!props.document.card_layout) return []
  const needle = query.value.trim().toLocaleLowerCase()
  return (props.document.cards ?? []).filter(card => !needle || card.search_text?.toLocaleLowerCase().includes(needle)).map(card => {
    if (!card.to) throw new Error('A catalog card has no destination')
    return { id: card.id, label: card.label, to: card.to, imageUrl: card.image ?? null, eyebrow: card.eyebrow ?? '', summary: card.summary ?? '',
      ...(card.badge ? { status: { label: card.badge.label, color: card.badge.tone } } : {}) }
  })
})
const { preference: deviceAppearance, setPreference } = usePlatformTheme()
const appearanceOptions = computed(() => props.document.rows.flatMap(row => row.action?.kind === 'set_device_appearance'
  ? [{ value: row.action.value, label: row.label, description: row.summary }] : []))
const selectedAppearance = ref(deviceAppearance.value)
const linkedFilters = computed(() => props.document.filters?.flatMap(filter => filter.to ? [{ ...filter, to: filter.to }] : []) ?? [])
const toggleFields = computed(() => props.document.fields.filter(field => field.kind === 'toggle'))
const catalogForm = computed(() => props.document.commit?.kind === 'save_catalog_fields')
const documentFields = computed(() => props.document.fields.filter(field => field.kind !== 'toggle'))
const openField = ref<string | null>(null)
const draft = ref<Record<string, string>>({})
const draftLists = ref<Record<string, string[]>>({})
const baseline = shallowRef(props.document)
const saving = ref(false)
const formValid = computed(() => !catalogForm.value || props.document.fields.every(field => {
  const text = draft.value[field.key] ?? ''
  if (field.kind === 'tags') {
    const values = draftLists.value[field.key] ?? []
    return field.disabled || (field.optional || values.length > 0) && (!field.max_items || values.length <= field.max_items)
      && (!field.max_length || values.every(value => value.length <= field.max_length!))
  }
  return field.disabled || (field.optional || Boolean(text.trim()))
    && (!field.max_length || text.length <= field.max_length)
    && (field.kind !== 'url' || !text.trim() || URL.canParse(text.trim()) && new URL(text.trim()).protocol === 'https:')
}))
const dirty = computed(() => props.document.selection === 'single'
  ? selectedAppearance.value !== deviceAppearance.value
  : baseline.value.fields.some(field => field.kind === 'tags'
    ? JSON.stringify(draftLists.value[field.key]) !== JSON.stringify(field.values)
    : draft.value[field.key] !== field.value))
function reset() {
  baseline.value = props.document
  selectedAppearance.value = deviceAppearance.value
  draft.value = Object.fromEntries(props.document.fields.map(field => [field.key, field.value]))
  draftLists.value = Object.fromEntries(props.document.fields.flatMap(field => field.kind === 'tags' && field.values ? [[field.key, field.values.slice()]] : []))
}
watch(() => props.document, (next, previous) => {
  const active = next.commit, old = previous?.commit
  if (previous && active?.kind === 'save_catalog_fields' && old?.kind === 'save_catalog_fields'
    && active.record_id && active.record_id === old.record_id && active.path === old.path
    && next.fields.map(field => field.key).join(':') === previous.fields.map(field => field.key).join(':')
    && dirty.value && !saving.value) return
  reset()
}, { immediate: true })
const style = computed(() => ({
  ...dashboardThemeStyle(props.document.presentation),
  '--document-gap': `${props.document.presentation.gap}px`,
  '--document-title-size': `${props.document.presentation.title_size}px`,
  '--document-value-size': `${props.document.presentation.value_size}px`,
  '--document-body-size': `${props.document.presentation.body_size}px`,
}))
const route = useRoute()
const requestOrigin = useRequestURL().origin
const { logOut, reauthenticate, scopeModel } = useDashboardMenu()
const catalogConfirmation = useOverlay().create(DashboardConfirmDialog)
const pendingAction = ref<string | null>(null)
const copiedLink = ref<string | null>(null)
const copyFailure = ref<string | null>(null)
async function copyLink(link: { id: string; url: string }) {
  copyFailure.value = null
  try {
    await navigator.clipboard.writeText(link.url)
    copiedLink.value = link.id
  } catch {
    copyFailure.value = link.id
  }
}
const listAction = ref<CatalogListEdit | null>(null)
const listTarget = ref('')
const listActionOpen = computed({
  get: () => Boolean(listAction.value),
  set: (open: boolean) => { if (!open && !pendingAction.value) listAction.value = null },
})
const listTargets = computed(() => listAction.value?.targets?.map(option => ({
  value: option.id, label: option.label, description: option.summary,
})) ?? [])
const actionError = ref(typeof route.query.error === 'string' && props.document.rows.some(row => row.action?.kind === 'link_login_provider')
  ? oauthErrorMessage(route.query.error, route.query.error_description) : '')
const confirmation = ref<Extract<CatalogScreenAction, { kind: 'sign_out' | 'delete_account' | 'delete_workspace' }> | null>(null)
const invitation = ref<Extract<CatalogScreenAction, { kind: 'join_invitation' }> | null>(null)
const invitationInput = ref('')
const invitationError = ref('')
const editing = ref(false)
const activation = ref<{ action: Extract<CatalogScreenAction, {kind: 'review_home_activation'}>; review: ActivationReview } | null>(null)
watch(() => props.document, () => { activation.value = null })
const confirmationError = ref('')
const confirmationInput = ref('')
const password = ref('')
const confirming = ref(false)
const confirmed = computed(() => {
  const action = confirmation.value
  return action?.kind === 'sign_out' || Boolean(action && confirmationInput.value === action.confirmation_value
    && (action.kind !== 'delete_account' || !action.requires_password || password.value))
})
const empty = computed(() => Boolean(props.document.empty_title && !props.document.fields.length && !props.document.issues?.length
  && !props.document.rows.some(row => !props.document.empty_group || row.group === props.document.empty_group)))
const shown = ref(props.document.page_size ?? Number.POSITIVE_INFINITY)
const pinned = computed(() => new Set(props.document.groups?.filter(group => group.pinned).map(group => group.id)))
const pagedRows = computed(() => props.document.rows.filter(row => !row.group || !pinned.value.has(row.group)))
const remaining = computed(() => shown.value < pagedRows.value.length)
const editableLists = computed(() => props.document.groups?.filter(group => group.list) ?? [])
const groups = computed<EditorNavigationGroup[]>(() => {
  const showing = new Set(pagedRows.value.slice(0, shown.value).map(row => row.id))
  const rows = props.document.rows.filter(row => showing.has(row.id) || (row.group && pinned.value.has(row.group)))
  return (props.document.groups?.filter(group => !group.list) ?? [{ id: 'screen', label: undefined }]).flatMap(({ id, label }) => {
    const items = rows.filter(row => !props.document.groups || row.group === id).map(row => ({
      id: row.id,
      label: row.label,
      summary: row.device_value === 'appearance' ? row.device_value_labels?.[deviceAppearance.value] : row.summary,
      to: editing.value ? row.remove?.to : row.to,
      externalUrl: !editing.value && row.external_url && (/^(?:https:\/\/|tel:)/.test(row.external_url)
        || (URL.canParse(row.external_url) && new URL(row.external_url).origin === requestOrigin)) ? row.external_url : undefined,
      icon: row.icon,
      ...(props.document.image_size ? { lead: { image: row.image, imageFit: row.image_fit, icon: row.icon, alt: row.avatar ? row.label : undefined, size: props.document.image_size } } : {}),
      lines: row.lines,
      value: editing.value ? row.remove?.label : row.value,
      valueDetail: row.value_detail,
      badge: row.badge,
      action: !editing.value && row.action ? (row.action.label === row.label ? {} : { label: row.action.label }) : undefined,
      disabled: row.id === pendingAction.value,
    }))
    return items.length ? [{ id, label, items }] : []
  })
})

function fieldSaved(key: string) {
  if (openField.value === key) openField.value = null
  emit('saved')
}

async function act(id: string) {
  const action = [...props.document.rows, ...props.document.toolbar ?? []].find(row => row.id === id)?.action
  if (!action || pendingAction.value || saving.value) return
  if (action.kind === 'sign_out' || action.kind === 'delete_account' || action.kind === 'delete_workspace') {
    confirmation.value = action
    confirmationError.value = ''
    confirmationInput.value = ''
    password.value = ''
    return
  }
  if (action.kind === 'join_invitation') {
    invitation.value = action
    invitationInput.value = ''
    invitationError.value = ''
    return
  }
  pendingAction.value = id
  actionError.value = ''
  try {
    switch (action.kind) {
      case 'catalog_list_edit': {
        if (!action.selected_ids?.length) throw new Error('The product to edit was not supplied.')
        if (action.mode === 'remove') {
          await writeCatalogListEdit(action, action.expected_ids.filter(item => !action.selected_ids!.includes(item)), action.expected_ids)
          await readSavedDocument()
        } else {
          listTarget.value = ''
          listAction.value = action
        }
        break
      }
      case 'remove_product_location': {
        if (!await catalogConfirmation.open({ title: action.title, description: action.detail, confirmLabel: action.label, cancelLabel: action.cancel_label })) return
        await applicationFetch(action.path, { method: 'DELETE', validate: (value): value is Record<string, unknown> =>
          isRecord(value) && value.success === true && isRecord(value.product) && value.product.id === action.product_id
          && Array.isArray(value.product.locations) && value.product.locations.every(row => isRecord(row) && row.location_id !== action.location_id) })
        const returnScope = new URL(action.return_to, requestOrigin).searchParams.get('location_id')
        if ((route.query.location_id ?? null) === returnScope) await readSavedDocument()
        emit('saved', action.return_to)
        break
      }
      case 'delete_catalog_section': {
        if (!await catalogConfirmation.open({ title: action.title, description: action.detail, confirmLabel: action.label, cancelLabel: action.cancel_label })) return
        await applicationFetch(action.path, { method: 'DELETE', validate: (value): value is Record<string, unknown> =>
          isRecord(value) && value.success === true && value.collection_id === action.collection_id })
        if (action.return_to) await navigateTo(action.return_to, { replace: true })
        else emit('saved')
        break
      }
      case 'review_home_activation': {
        const result = await applicationFetch(action.quote_path, { validate: (value): value is { review: ActivationReview } => isRecord(value) && activationReviewSchema.safeParse(value.review).success })
        activation.value = { action, review: result.review }
        break
      }
      case 'open_billing_portal': {
        const { url } = await applicationFetch(action.path, {
          method: 'POST', body: { return_path: action.return_path },
          validate: (value): value is { url: string } => isRecord(value) && typeof value.url === 'string' && value.url.startsWith('https://billing.stripe.com/'),
        })
        window.location.assign(url)
        break
      }
      case 'switch_workspace': {
        const peer = scopeModel.value?.peers.find(peer => (peer.id ?? null) === action.organization_id)
        if (!peer) throw new Error('Could not find this workspace.')
        if (peer.onSelect) peer.onSelect()
        else await navigateTo(action.to)
        break
      }
      case 'link_login_provider':
        await authClient.linkSocial({ provider: action.provider, callbackURL: action.return_path, errorCallbackURL: action.return_path }, { throw: true })
        break
      case 'revoke_login_session':
        await authClient.revokeSession({ token: action.token }, { throw: true })
        emit('saved')
        break
      case 'request_password_reset':
        await navigateTo(action.to)
        break
      case 'reauthenticate':
        await reauthenticate(action.return_path)
        break
    }
  } catch (error) {
    actionError.value = getErrorMessage(error, 'This action could not be completed.')
  } finally {
    pendingAction.value = null
  }
}

async function confirmAction() {
  const action = confirmation.value
  if (!action || confirming.value || !confirmed.value) return
  confirming.value = true
  confirmationError.value = ''
  try {
    if (action.kind === 'sign_out') await logOut()
    else if (action.kind === 'delete_workspace') {
      await authClient.organization.delete({ organizationId: action.organization_id }, { throw: true })
      clearNuxtData(key => key.startsWith('account-document-index:'))
      await refreshNuxtData([ACCOUNT_SETTINGS_SCREEN_KEY, 'dashboard:account-workspaces'])
      await navigateTo(action.return_path, { replace: true })
    } else {
      await authClient.deleteUser(action.requires_password ? { password: password.value } : {}, { throw: true })
      await navigateTo('/', { replace: true, external: true })
    }
    confirmation.value = null
  } catch (error) {
    confirmationError.value = getErrorMessage(error, 'This action could not be completed.')
  } finally {
    confirming.value = false
  }
}

async function joinInvitation() {
  const action = invitation.value
  if (!action) return
  const source = invitationInput.value.trim()
  const origin = window.location.origin
  let link: URL
  try {
    link = new URL(source, origin)
  } catch {
    invitationError.value = action.error
    return
  }
  if (![origin, 'https://blawby.com'].includes(link.origin) || link.username || link.password || link.hash
    || !/^\/accept-invitation\/[a-zA-Z0-9_-]+$/.test(link.pathname)) {
    invitationError.value = action.error
    return
  }
  await navigateTo(link.pathname)
}

async function activateHomes() {
  const current = activation.value
  if (!current?.review.submit_label || confirming.value) return
  const { action, review } = current
  const ids = action.targets.map(target => target.product_id)
  confirming.value = true
  actionError.value = ''
  try {
    const result = await applicationFetch(action.submit_path, { method: 'POST', body: { product_ids: ids, terms: review.terms },
      validate: (value): value is { sync_requested: boolean } => isRecord(value) && typeof value.sync_requested === 'boolean' && Array.isArray(value.product_ids)
        && value.product_ids.length === ids.length && value.product_ids.every((id, index) => id === ids[index]) })
    activation.value = null
    emit('saved')
    if (result.sync_requested) await navigateTo(action.airbnb_to)
  } catch (error) {
    actionError.value = getErrorMessage(error, 'The listings could not be turned on.')
  } finally { confirming.value = false }
}

async function saveMedia(assetId: string | null) {
  const action = props.document.media_edit
  if (!action || saving.value) return
  saving.value = true
  actionError.value = ''
  try {
    await applicationFetch(action.path, { method: 'PUT', body: { placement: action.placement, asset_id: assetId },
      validate: (value): value is { asset_ids: string[] } => isRecord(value) && Array.isArray(value.asset_ids)
        && (assetId ? value.asset_ids.length === 1 && value.asset_ids[0] === assetId : value.asset_ids.length === 0),
    })
    emit('saved')
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'The photo could not be saved.')
  } finally {
    saving.value = false
  }
}

async function refreshList() {
  if (pendingAction.value) return
  pendingAction.value = 'refresh-list'
  actionError.value = ''
  try {
    await props.reloadOnSave?.()
    listAction.value = null
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'The current items could not be loaded.')
  } finally {
    pendingAction.value = null
  }
}

async function saveSelectedList() {
  const action = listAction.value
  if (!action?.selected_ids || pendingAction.value) return
  const target = action.targets?.find(option => option.id === listTarget.value)
  if (!target) return
  pendingAction.value = 'save-list'
  actionError.value = ''
  try {
    const selected = action.selected_ids
    const expected = action.mode === 'add' ? target.expected_ids : action.expected_ids
    const ids = action.mode === 'add' ? [...new Set([...expected, ...selected])] : expected.filter(id => !selected.includes(id))
    await writeCatalogListEdit(action, ids, expected, target)
    await readSavedDocument()
    listAction.value = null
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'The membership could not be saved.')
  } finally {
    pendingAction.value = null
  }
}

async function readSavedDocument() {
  if (!props.reloadOnSave) return
  try { await props.reloadOnSave() } catch (cause) {
    throw new Error(`The change was saved. ${getErrorMessage(cause, 'The saved product could not be loaded again.')}`, { cause })
  }
}

async function save() {
  if (!dirty.value || !formValid.value || saving.value) return
  saving.value = true
  actionError.value = ''
  try {
    if (props.document.selection === 'single') {
      if (!appearanceOptions.value.some(choice => choice.value === selectedAppearance.value)) throw new Error('Choose an available appearance.')
      setPreference(selectedAppearance.value)
    } else {
      const commit = baseline.value.commit
      if (commit?.kind === 'save_catalog_fields') {
        const fields = baseline.value.fields.filter(field => !field.disabled).map(field => {
          if (field.kind === 'tags') {
            const entries = draftLists.value[field.key] ?? []
            return { key: field.key, section: field.section, value: !entries.length && field.empty_as_null ? null : entries }
          }
          const text = draft.value[field.key] ?? ''
          const cleaned = field.trim ? text.trim() : text
          const value = cleaned && field.kind === 'url' ? new URL(cleaned).toString() : cleaned
          return { key: field.key, section: field.section, value: field.kind === 'toggle' ? value === 'true' : !value && field.empty_as_null ? null : value }
        })
        const body: Record<string, unknown> = { ...commit.body }
        const details = Object.fromEntries(fields.filter(field => field.section === 'details').map(field => [field.key, field.value]))
        if (Object.keys(details).length) body.details = details
        for (const field of fields) if (!field.section) body[field.key] = field.value
        const response = await applicationFetch(commit.path, {
          method: commit.method, body,
          validate: (value): value is Record<string, unknown> => isRecord(value) && value.success === true,
        })
        const record = response[commit.resource]
        if (!isRecord(record) || typeof record.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(record.id)
          || (commit.record_id && record.id !== commit.record_id)) throw new Error('The saved record could not be verified.')
        const target = commit.readback_row
        const rows = target ? record[target.collection] : undefined
        const saved = target ? Array.isArray(rows) && rows.find(row => isRecord(row) && row[target.key] === target.id) : record
        if (!isRecord(saved) || !fields.every(field => {
          const values = field.section ? saved[field.section] : saved
          if (!isRecord(values)) return false
          const actual = values[field.key] ?? null
          return Array.isArray(field.value) ? Array.isArray(actual) && JSON.stringify(actual) === JSON.stringify(field.value) : actual === field.value
        })) throw new Error('The saved changes could not be verified.')
        await readSavedDocument()
        emit('saved', commit.return_path_template?.replace('{record_id}', record.id))
        return
      }
      if (commit?.kind !== 'save_notification_preferences' || commit.path !== '/api/user/notification-preferences' || props.document.fields.some(field => field.kind !== 'toggle')) {
        throw new Error('This screen cannot save its fields.')
      }
      await applicationFetch(commit.path, {
        method: commit.method,
        body: { ...commit.body, ...Object.fromEntries(props.document.fields.map(field => [field.key, draft.value[field.key] === 'true'])) },
        validate: (value): value is { preferences: object; labels: object } => isRecord(value) && isRecord(value.preferences) && isRecord(value.labels),
      })
      await refreshNuxtData([ACCOUNT_SETTINGS_SCREEN_KEY, ACCOUNT_NOTIFICATIONS_SCREEN_KEY])
    }
    emit('saved')
  } catch (cause) {
    actionError.value = getErrorMessage(cause, 'Your changes could not be saved.')
  } finally {
    saving.value = false
  }
}

const writing = computed(() => saving.value || pendingAction.value !== null)
defineExpose({ dirty, formValid, saving: writing, save, cancel: reset })
</script>

<style>
.dashboard-document-rows .editor-navigation-row { gap: var(--document-gap); }
.dashboard-document-card-label, .dashboard-document-rows .editor-navigation-label { font-size: var(--document-title-size); }
.dashboard-document-card-summary, .dashboard-document-rows .editor-navigation-summary { font-size: var(--document-body-size); }
</style>
