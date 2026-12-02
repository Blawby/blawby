<template>
  <DashboardLeafPanel id="hostaway-migration-step" :title="labels[openKey]" :lead="lead" :save-label="saveLabel" :saving="busy" :disabled="disabled" :error="error" @save="save">
    <template #right>
      <UButton v-if="previous" :to="`${base}/${previous}`" :label="$t('cms.back')" color="neutral" variant="ghost" :disabled="busy" />
    </template>

    <div :inert="busy">
    <div v-if="openKey === 'upload'" class="space-y-6">
      <ol class="list-decimal space-y-3 ps-5 text-base text-muted">
        <li>{{ $t('cms.pause_the_airbnb_listings_you_are_moving_and_keep_them_paused_while') }}</li>
        <li><i18n-t keypath="cms.in_hostaway_open_content_1_and_choose_the_complete_list_of_fields" scope="global"><template #content_1><strong class="text-highlighted">{{ $t('cms.reservations_download_report') }}</strong></template></i18n-t></li>
        <li>{{ $t('cms.include_every_current_and_future_stay_across_all_booking_channels_include_guests') }}</li>
      </ol>
      <UButton to="https://support.hostaway.com/hc/en-us/articles/360021922293-Reservations-Download-Reservations-via-CSV" target="_blank" external :label="$t('cms.hostaway_export_instructions')" icon="i-lucide-external-link" color="neutral" variant="link" />
      <UFormField :label="$t('cms.reservation_export')" required>
        <input type="file" accept=".csv,text/csv" :aria-label="$t('cms.reservation_export')" class="block w-full rounded-xl border border-default p-4 text-base file:me-4 file:rounded-lg file:border-0 file:bg-elevated file:px-4 file:py-2 file:font-medium" :disabled="busy" @change="readFile">
      </UFormField>
      <p v-if="draft.filename" class="text-sm text-muted">{{ $t('cms.value_1_value_2_reservation_rows', { value_1: draft.filename, value_2: preview?.rows.length ?? 0 }) }}</p>
      <UCheckbox v-model="draft.paused" :label="$t('cms.i_ve_paused_the_affected_airbnb_listings_for_this_handover')" />
      <p class="text-sm text-muted">{{ $t('cms.blawby_does_not_pause_or_reopen_your_listings_manual_blocks_are_reviewed') }}</p>
      <UAlert v-if="context && !context.homes.length" color="warning" variant="soft" :title="$t('cms.add_your_airbnb_homes_first')" :description="$t('cms.keep_the_listings_paused_sync_the_homes_you_are_moving_then_return')" />
      <UButton v-if="context && !context.homes.length" :to="airbnbPath" :label="$t('cms.open_airbnb_sync')" color="neutral" variant="outline" />
    </div>

    <div v-else-if="openKey === 'columns'" class="space-y-7">
      <div class="grid gap-5 sm:grid-cols-2">
        <UFormField :label="$t('cms.date_format')" required>
          <USelect v-model="draft.date_format" :items="dateFormats" :placeholder="$t('cms.choose_the_export_s_date_format')" :aria-label="$t('cms.date_format')" class="w-full" @update:model-value="invalidate" />
        </UFormField>
        <UFormField :label="$t('cms.decimal_format')" required>
          <USelect v-model="draft.decimal_format" :items="decimalFormats" :placeholder="$t('cms.choose_the_export_s_decimal_format')" :aria-label="$t('cms.decimal_format')" class="w-full" @update:model-value="invalidate" />
        </UFormField>
      </div>
      <div class="space-y-5">
        <UFormField v-for="field in requiredFields" :key="field" :label="MIGRATION_FIELD_LABELS[field]" :required="field === 'source_id' || field === 'source_listing'">
          <USelect :model-value="draft.columns[field] || unmappedColumn" :items="columnItems" :aria-label="MIGRATION_FIELD_LABELS[field]" class="w-full" @update:model-value="setColumn(field, String($event))" />
        </UFormField>
      </div>
      <details class="rounded-xl border border-default p-4">
        <summary class="cursor-pointer font-medium text-highlighted">{{ $t('cms.additional_details_and_payment_receipts') }}</summary>
        <div class="mt-5 space-y-5">
          <UFormField v-for="field in optionalFields" :key="field" :label="MIGRATION_FIELD_LABELS[field]">
            <USelect :model-value="draft.columns[field] || unmappedColumn" :items="columnItems" :aria-label="MIGRATION_FIELD_LABELS[field]" class="w-full" @update:model-value="setColumn(field, String($event))" />
          </UFormField>
        </div>
      </details>
      <p class="text-sm text-muted">{{ $t('cms.suggested_column_matches_are_shown_for_you_to_confirm_missing_values_stay') }}</p>
    </div>

    <div v-else-if="openKey === 'homes'" class="space-y-8">
      <p class="text-sm text-muted">{{ $t('cms.compare_every_hostaway_home_s_calendar_including_homes_absent_from_this_export') }}</p>
      <UAlert v-if="!draft.columns.source_listing" color="warning" variant="soft" :description="$t('cms.choose_the_hostaway_property_column_before_matching_your_homes')" />
      <UAlert v-else-if="preview && !preview.source_listings.length" color="neutral" variant="soft" :description="$t('cms.no_properties_have_current_or_future_reservation_rows_select_any_homes_with')" />
      <div v-for="source in preview?.source_listings ?? []" :key="source" class="space-y-3 border-b border-default pb-6">
        <UFormField :label="source" required>
          <USelect :model-value="ownHome(source)" :items="homeItems" :placeholder="$t('cms.choose_the_matching_blawby_home')" :aria-label="$t('cms.blawby_home_for_value_1', { value_1: source })" class="w-full" @update:model-value="setHome(source, String($event))" />
        </UFormField>
        <p v-if="mappedHome(source)" class="text-sm text-muted">{{ mappedHome(source)!.timezone }} · {{ mappedHome(source)!.currency }}</p>
      </div>
      <UFormField :label="$t('cms.other_homes_with_manual_blocked_dates')" :description="$t('cms.include_homes_missing_from_the_reservation_export_if_their_hostaway_calendars_have')">
        <USelect :model-value="draft.additional_homes" :items="additionalHomeItems" multiple :placeholder="$t('cms.choose_any_other_homes_to_review')" :aria-label="$t('cms.other_homes_with_manual_blocked_dates')" class="w-full" @update:model-value="setAdditionalHomes($event)" />
      </UFormField>
      <DashboardSurface v-for="home in mappedHomes" :key="home.product_id" :presentation="dashboardPresentation" class="space-y-5">
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.value_1_manual_blocked_dates', { value_1: home.name }) }}</h2>
        <p class="text-sm text-muted">{{ $t('cms.check_this_home_s_hostaway_calendar_for_maintenance_owner_stays_and_other') }}</p>
        <div v-for="block in blocksFor(home.product_id)" :key="block.index" class="space-y-4 border-t border-default pt-4">
          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField :label="$t('cms.blocked_from')" required><UInput v-model="block.value.from" type="date" :aria-label="$t('cms.blocked_from')" class="w-full" @update:model-value="invalidate" /></UFormField>
            <UFormField :label="$t('cms.first_available_date')" required><UInput v-model="block.value.to" type="date" :min="block.value.from || undefined" :aria-label="$t('cms.first_available_date')" class="w-full" @update:model-value="invalidate" /></UFormField>
          </div>
          <UFormField :label="$t('cms.reason')"><UTextarea v-model="block.value.note" :rows="3" :aria-label="$t('cms.block_reason')" class="w-full" @update:model-value="invalidate" /></UFormField>
          <UButton :label="$t('cms.remove_blocked_dates')" color="neutral" variant="link" @click="removeBlock(block.index)" />
        </div>
        <UButton :label="$t('cms.add_blocked_dates')" icon="i-lucide-plus" color="neutral" variant="outline" @click="addBlock(home.product_id)" />
        <UCheckbox :model-value="draft.blocks_reviewed.includes(home.product_id)" :label="$t('cms.i_checked_value_1_s_manual_blocks_and_included_every_missing_closure', { value_1: home.name })" @update:model-value="reviewBlocks(home.product_id, Boolean($event))" />
      </DashboardSurface>
      <UButton v-if="context && !context.homes.length" :to="airbnbPath" :label="$t('cms.open_airbnb_sync')" color="neutral" variant="outline" />
    </div>

    <div v-else-if="openKey === 'review'" class="space-y-6">
      <template v-if="preview">
        <div class="grid grid-cols-2 gap-3">
          <DashboardSurface v-for="stat in counts" :key="stat.label" :presentation="dashboardPresentation" as="div"><span class="block text-2xl font-semibold text-highlighted">{{ stat.count }}</span><span class="text-sm text-muted">{{ stat.label }}</span></DashboardSurface>
        </div>
        <UAlert v-if="dirty" color="warning" variant="soft" :description="$t('cms.you_changed_the_source_details_update_the_preview_before_importing')" />
        <UAlert v-for="issue in preview.issues" :key="issue" color="warning" variant="soft" :description="issue" />
        <p class="text-sm text-muted">{{ $t('cms.confirmed_unpaid_stays_still_occupy_their_nights_existing_channel_bookings_are_checked') }}</p>
        <DashboardSurface v-if="draft.blocks.length" :presentation="dashboardPresentation" class="space-y-3">
          <h2 class="font-semibold text-highlighted">{{ $t('cms.manual_blocked_dates_to_move') }}</h2>
          <p v-for="(block, index) in draft.blocks" :key="index" class="text-sm text-muted">{{ $t('cms.value_1_value_2_value_3_first_available', { value_1: targetName(block.product_id), value_2: block.from, value_3: block.to }) }}<template v-if="block.note"> · {{ block.note }}</template></p>
        </DashboardSurface>
        <DashboardSurface v-for="row in preview.rows" :key="row.row_number" :presentation="dashboardPresentation" as="article">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0"><p class="font-medium text-highlighted">{{ row.stay?.guest_name || row.source.guest_name || $t('cms.row_value_1', { value_1: row.row_number }) }}</p><p class="mt-1 text-sm text-muted">{{ row.source_listing }} → {{ targetName(row.product_id) }} · {{ row.source_id || $t('cms.missing_reservation_id') }}</p><p v-if="row.stay" class="mt-1 text-sm text-muted">{{ row.stay.check_in_date }} → {{ row.stay.check_out_date }} · {{ row.stay.currency }} {{ amount(row.stay.total_minor, row.stay.currency) }} · {{ row.stay.payment_status }}</p></div>
            <UBadge :color="row.state === 'needs_attention' ? 'warning' : row.state === 'skipped' ? 'neutral' : 'success'" variant="soft" :label="rowLabel(row.state)" />
          </div>
          <p v-if="row.skip_reason" class="mt-3 text-sm text-muted">{{ row.skip_reason }}</p>
          <ul v-if="row.issues.length" class="mt-3 list-disc space-y-1 ps-5 text-sm text-error"><li v-for="issue in row.issues" :key="issue">{{ issue }}</li></ul>
          <UButton v-if="row.existing_booking_id" :to="stayPath(row.existing_booking_id)" :label="$t('cms.view_existing_stay')" color="neutral" variant="link" class="mt-2" />
          <details v-if="row.state === 'needs_attention' && row.source_id" class="mt-4 border-t border-default pt-4">
            <summary class="cursor-pointer font-medium">{{ $t('cms.correct_this_reservation_s_source_details') }}</summary>
            <p class="mt-3 text-sm text-muted">{{ $t('cms.enter_only_values_you_can_confirm_from_the_original_record_property_and') }}</p>
            <div class="mt-4 grid gap-4 sm:grid-cols-2">
              <UFormField v-for="field in correctionFields" :key="field" :label="MIGRATION_FIELD_LABELS[field]">
                <USelect v-if="field === 'payment_method'" :model-value="overrideValue(row.source_id, field) || 'source'" :items="paymentMethods" :aria-label="$t('cms.value_1_for_value_2', { value_1: MIGRATION_FIELD_LABELS[field], value_2: row.source_id })" class="w-full" @update:model-value="editRow(row.source_id, field, $event === 'source' ? '' : String($event))" />
                <UInput v-else :model-value="overrideValue(row.source_id, field) ?? ''" :placeholder="row.source[field] || undefined" :aria-label="$t('cms.value_1_for_value_2', { value_1: MIGRATION_FIELD_LABELS[field], value_2: row.source_id })" class="w-full" @update:model-value="editRow(row.source_id, field, String($event ?? ''))" />
              </UFormField>
            </div>
          </details>
        </DashboardSurface>
      </template>
      <p v-else class="text-muted">{{ $t('cms.upload_an_export_and_match_its_columns_and_homes_to_build_your') }}</p>
      <div v-if="receipt" class="space-y-3 border-t border-default pt-6">
        <h2 class="text-lg font-semibold">{{ $t('cms.import_results') }}</h2>
        <p class="text-sm text-muted">{{ $t('cms.value_1_imported_value_2_already_here_value_3_remaining_value_4', { value_1: receipt.imported, value_2: receipt.existing, value_3: receipt.remaining, value_4: receipt.failed }) }}</p>
        <DashboardSurface v-for="outcome in receipt.outcomes" :key="outcome.source_id" :presentation="dashboardPresentation" as="article" class="text-sm">
          <p class="font-medium" :class="outcome.state === 'failed' ? 'text-error' : 'text-highlighted'">{{ outcome.source_id }} · {{ outcome.state === 'failed' && outcome.committed ? $t('cms.saved_needs_attention') : outcomeLabels[outcome.state] }}</p>
          <p v-if="outcome.detail" class="mt-1 text-muted">{{ outcome.detail }}</p>
          <UButton v-if="outcome.booking_id" :to="stayPath(outcome.booking_id)" :label="$t('cms.view_saved_stay')" color="neutral" variant="link" />
        </DashboardSurface>
        <p v-for="block in receipt.blocks" :key="`${block.product_id}:${block.from}`" class="text-sm" :class="block.state === 'failed' ? 'text-error' : 'text-muted'">{{ block.from }}–{{ block.to }} · {{ block.state === 'saved' ? $t('cms.closed_dates_saved') : block.state === 'pending' ? $t('cms.waiting_to_save') : block.committed ? $t('cms.saved_needs_attention') : $t('cms.not_saved') }}<template v-if="block.detail">: {{ block.detail }}</template></p>
      </div>
    </div>

    <div v-else class="space-y-6">
      <UAlert v-if="!receipt" color="warning" variant="soft" :description="$t('cms.import_your_reviewed_stays_before_checking_the_handover_upload_the_same_export')" />
      <UAlert v-else-if="dirty" color="warning" variant="soft" :description="$t('cms.your_source_details_changed_return_to_review_your_move_and_update_the')" />
      <UAlert v-else-if="!importComplete" color="warning" variant="soft" :description="$t('cms.some_records_are_unfinished_or_still_need_delivery_return_to_review_your')" />
      <template v-else>
        <p class="text-base text-highlighted">{{ $t('cms.value_1_stays_imported_value_2_already_here_value_3_remaining_value', { value_1: receipt.imported, value_2: receipt.existing, value_3: receipt.remaining, value_4: receipt.failed }) }}</p>
        <UAlert v-if="!verification" color="neutral" variant="soft" :title="$t('cms.calendar_checks_are_still_required')" :description="$t('cms.saved_stays_and_closures_must_be_checked_against_connected_calendars_before_you')" />
        <template v-else>
          <UAlert :color="verification.state === 'verified' ? 'success' : 'warning'" variant="soft" :title="verification.state === 'verified' ? $t('cms.occupied_dates_are_protected') : $t('cms.the_handover_needs_attention')" :description="verification.state === 'verified' ? $t('cms.blawby_read_the_imported_stays_and_checked_the_covered_dates_on_connected') : $t('cms.keep_affected_listings_paused_while_you_resolve_the_items_below')" />
          <ul v-if="verification.issues.length" class="list-disc space-y-2 ps-5 text-sm text-error"><li v-for="issue in verification.issues" :key="issue">{{ issue }}</li></ul>
          <DashboardSurface v-for="home in verification.homes" :key="home.product_id" :presentation="dashboardPresentation" as="article" class="space-y-2">
            <p class="font-medium text-highlighted">{{ home.name }}</p>
            <p class="text-sm text-muted">{{ $t('cms.value_1_dates_checked_value_2_dates_not_verified', { value_1: home.checked_dates.length, value_2: home.unverified_dates.length }) }}</p>
            <p v-if="home.detail" class="text-sm text-muted">{{ home.detail }}</p>
            <details v-if="home.unverified_dates.length" class="text-sm text-muted"><summary class="cursor-pointer font-medium">{{ $t('cms.dates_still_needing_verification') }}</summary><p class="mt-2 break-words">{{ home.unverified_dates.join(', ') }}</p></details>
            <ul v-if="home.mismatches.length" class="list-disc space-y-1 ps-5 text-sm text-error"><li v-for="mismatch in home.mismatches" :key="mismatch">{{ mismatch }}</li></ul>
          </DashboardSurface>
          <template v-if="verification.state === 'verified'">
            <p class="text-sm text-muted">{{ $t('cms.review_your_arrival_instructions_and_any_overlapping_reservations_when_you_are_ready') }}</p>
            <UButton to="https://www.airbnb.com/hosting/listings" target="_blank" external :label="$t('cms.open_airbnb_listings')" color="neutral" variant="outline" icon="i-lucide-external-link" />
            <UCheckbox v-model="unpaused" :label="$t('cms.i_ve_reviewed_the_handover_and_reopened_the_listings_i_want_to')" />
            <UAlert v-if="unpaused" color="success" variant="soft" :title="$t('cms.checks_complete_for_these_homes_and_records')" :description="$t('cms.blawby_now_holds_these_stays_and_blocked_dates_keep_the_source_export')" />
          </template>
        </template>
      </template>
    </div>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { migrationKey } from '../hostaway-migration.vue'
import { MIGRATION_FIELDS, MIGRATION_REQUIRED_FIELDS, MIGRATION_FIELD_LABELS, type MigrationField, type MigrationRow } from '~/shared/stay-migration'
import { formatMinorAmount } from '~/shared/prices'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const migration = inject(migrationKey)
if (!migration) throw createError({ statusCode: 500, get message() { return t('cms.the_migration_task_is_not_available') } })
const { draft, context, preview, receipt, verification, openKey, labels, base, busy, error, unpaused, dirty, importComplete, saveLabel, disabled, save, readFile, invalidate, editRow } = migration
const route = useRoute()
const order = ['upload', 'columns', 'homes', 'review', 'verify'] as const
if (!order.includes(route.params.step as typeof order[number])) throw createError({ statusCode: 404, get message() { return t('cms.migration_step_not_found') } })
const previous = computed(() => order[order.indexOf(openKey.value) - 1])
const lead = computed(() => ({ upload: 'Keep existing occupancy protected while you move.', columns: 'Confirm which export columns describe each reservation.', homes: 'Match each property explicitly and account for manual closures.', review: 'Check every stay before it changes your calendar.', verify: 'Saved records and verified channel availability are separate checks.' })[openKey.value])
const dateFormats = [{ get label() { return t('cms.year_month_day_2026_11_04') }, value: 'iso' }, { get label() { return t('cms.month_day_year_11_04_2026') }, value: 'mdy' }, { get label() { return t('cms.day_month_year_04_11_2026') }, value: 'dmy' }]
const decimalFormats = [{ get label() { return t('cms.decimal_point_3700_00') }, value: 'dot' }, { get label() { return t('cms.decimal_comma_3700_00') }, value: 'comma' }]
const unmappedColumn = computed(() => { let value = '__unmapped__'; while (preview.value?.headers.includes(value)) value += '_'; return value })
const columnItems = computed(() => [{ get label() { return t('cms.not_in_this_export') }, value: unmappedColumn.value }, ...(preview.value?.headers ?? []).map(value => ({ label: value, value }))])
const requiredFields = MIGRATION_REQUIRED_FIELDS
const optionalFields = MIGRATION_FIELDS.filter(field => !MIGRATION_REQUIRED_FIELDS.includes(field))
const correctionFields = MIGRATION_FIELDS.filter(field => !['source_id', 'source_listing'].includes(field))
const paymentMethods = [{ get label() { return t('cms.use_the_export_value') }, value: 'source' }, { get label() { return t('cms.cash') }, value: 'cash' }, { get label() { return t('cms.bank_transfer') }, value: 'bank_transfer' }, { get label() { return t('cms.card_received_elsewhere') }, value: 'card_external' }, { get label() { return t('cms.other') }, value: 'other' }]
const homeItems = computed(() => (context.value?.homes ?? []).map(home => ({ label: home.name, value: home.product_id })))
const additionalHomeItems = computed(() => homeItems.value.filter(home => !Object.values(draft.value.homes).includes(home.value)))
const mappedHomes = computed(() => (context.value?.homes ?? []).filter(home => [...Object.values(draft.value.homes), ...draft.value.additional_homes].includes(home.product_id)))
const ownHome = (source: string) => Object.hasOwn(draft.value.homes, source) ? draft.value.homes[source] : undefined
const mappedHome = (source: string) => context.value?.homes.find(home => home.product_id === ownHome(source))
const targetName = (productId: string | null) => context.value?.homes.find(home => home.product_id === productId)?.name ?? 'Unmatched home'
const overrideValue = (sourceId: string, field: MigrationField) => draft.value.overrides && Object.hasOwn(draft.value.overrides, sourceId) ? draft.value.overrides[sourceId]?.[field] : undefined
const blocksFor = (productId: string) => draft.value.blocks.map((value, index) => ({ value, index })).filter(block => block.value.product_id === productId)
function setHome(source: string, productId: string) {
  draft.value.homes = { ...draft.value.homes, [source]: productId }
  draft.value.additional_homes = draft.value.additional_homes.filter(id => !Object.values(draft.value.homes).includes(id))
  pruneTargets()
  invalidate()
}
function setAdditionalHomes(ids: unknown) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error(t('cms.choose_homes_from_the_available_list'))
  draft.value.additional_homes = ids
  pruneTargets()
  invalidate()
}
function pruneTargets() {
  const selected = new Set([...Object.values(draft.value.homes), ...draft.value.additional_homes])
  draft.value.blocks = draft.value.blocks.filter(block => selected.has(block.product_id))
  draft.value.blocks_reviewed = draft.value.blocks_reviewed.filter(id => selected.has(id))
}
function setColumn(field: MigrationField, value: string) {
  const column = value === unmappedColumn.value ? '' : value
  if (draft.value.columns[field] === column) return
  draft.value.columns[field] = column
  if (field === 'source_id' || field === 'source_listing') {
    draft.value.homes = {}; draft.value.overrides = {}; draft.value.blocks = []; draft.value.blocks_reviewed = []; draft.value.additional_homes = []
    receipt.value = null
  }
  invalidate()
}
function addBlock(productId: string) { draft.value.blocks.push({ product_id: productId, from: '', to: '', note: '' }); draft.value.blocks_reviewed = draft.value.blocks_reviewed.filter(id => id !== productId); invalidate() }
function removeBlock(index: number) { const productId = draft.value.blocks[index]!.product_id; draft.value.blocks.splice(index, 1); draft.value.blocks_reviewed = draft.value.blocks_reviewed.filter(id => id !== productId); invalidate() }
function reviewBlocks(productId: string, checked: boolean) { draft.value.blocks_reviewed = draft.value.blocks_reviewed.filter(id => id !== productId); if (checked) draft.value.blocks_reviewed.push(productId); invalidate() }
const counts = computed(() => [{ get label() { return t('cms.ready_to_import') }, count: preview.value?.counts.ready ?? 0 }, { get label() { return t('cms.already_in_blawby') }, count: preview.value?.counts.existing ?? 0 }, { get label() { return t('cms.need_attention') }, count: preview.value?.counts.needs_attention ?? 0 }, { get label() { return t('cms.skipped_with_a_reason') }, count: preview.value?.counts.skipped ?? 0 }])
const rowLabel = (state: MigrationRow['state']) => ({ ready: 'Ready', existing: 'Already here', skipped: 'Skipped', needs_attention: 'Needs attention' })[state]
const outcomeLabels = { imported: 'Imported', existing: 'Already here', skipped: 'Skipped', failed: 'Not saved', pending: 'Waiting to import' }
const amount = (minor: number, currency: string) => formatMinorAmount(minor, currency)
const airbnbPath = computed(() => `/dashboard/${String(route.params.org_slug)}/integrations/airbnb`)
const stayPath = (id: string) => `/dashboard/${String(route.params.org_slug)}/bookings/${id}`
</script>
