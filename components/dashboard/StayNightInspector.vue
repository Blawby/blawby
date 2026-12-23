<template>
  <div data-testid="stay-night-inspector" class="space-y-3">
    <div class="flex items-center justify-between gap-3">
      <UButton v-if="selectDates" color="neutral" class="rounded-full px-4 py-2" :label="dateLabel" :aria-label="$t('cms.select_nights')" :disabled="busy" @click="$emit('dates')" />
      <span v-else class="rounded-full bg-inverted px-4 py-2 text-sm font-medium text-inverted">{{ dateLabel }}</span>
      <UButton icon="i-lucide-x" :aria-label="$t('cms.clear_selected_value_1', { value_1: nouns.units })" color="neutral" variant="soft" square class="rounded-full" :disabled="busy" @click="$emit('clear')" />
    </div>
    <div class="flex items-start justify-between gap-3">
      <p class="min-w-0 truncate text-sm font-medium text-highlighted" :title="scope">{{ scope }}</p>
      <div v-if="calendarTo || homeEditorTo" class="flex shrink-0 flex-wrap justify-end gap-x-3 gap-y-1">
        <ULink v-if="calendarTo" :to="calendarTo" class="text-xs font-medium text-highlighted underline">{{ $t('cms.open_calendar') }}</ULink>
        <UButton v-if="homeEditorTo" :to="`${homeEditorTo}/internal-name`" :label="$t('cms.edit_internal_name')" color="neutral" variant="link" size="xs" class="p-0 underline" :disabled="busy" />
      </div>
    </div>
    <details v-if="rangeWeekdays.length > 1" class="rounded-xl border border-default p-3">
      <summary class="cursor-pointer text-sm font-medium text-highlighted">{{ $t('cms.apply_to_value_1', { value_1: weekdaySummary }) }}</summary>
      <div class="mt-3 flex flex-wrap gap-1.5" role="group" :aria-label="$t('cms.apply_to_weekdays')">
        <UButton
          v-for="day in WEEK"
          :key="day"
          :label="WEEKDAY_LABELS[day]"
          :aria-label="WEEKDAY_NAMES[day]"
          :aria-pressed="applies(day)"
          color="neutral"
          :variant="applies(day) ? 'solid' : 'outline'"
          class="rounded-full px-3"
          :disabled="busy || !rangeWeekdays.includes(day) || applies(day) && chosenDays.length === 1"
          @click="toggleWeekday(day)"
        />
      </div>
      <p class="mt-2 text-sm text-muted">{{ $t('cms.the_change_applies_only_to_the_chosen_weekdays_within_these_dates') }}</p>
      <p v-if="weekdays" class="mt-1 text-sm text-muted" data-testid="stay-night-weekdays">{{ weekdaySummary }}</p>
    </details>
    <UAlert v-if="error" color="error" variant="soft" :description="error" />
    <UAlert v-if="notice" color="warning" variant="soft" :description="notice" />
    <p v-if="result && concern === 'summary'" class="text-sm text-highlighted" data-testid="stay-night-result">{{ result }}</p>
    <UAlert v-if="blocker && concern === 'summary'" color="neutral" variant="soft" :description="blocker" data-testid="stay-night-blocker" :actions="manage ? [{ label: blockerAction?.label ?? $t('cms.change_minimum_nights'), color: 'neutral', variant: 'solid', ...(blockerAction?.to ? { to: blockerAction.to } : { onClick: () => $emit('blocker') }) }] : undefined" />
    <template v-if="concern === 'summary'">
      <UCard class="rounded-xl bg-inverted text-inverted" :ui="{ body: 'p-3' }">
        <div class="flex items-center justify-between gap-4">
          <p class="text-sm">{{ availabilityLabel }}</p>
          <USwitch v-if="nights.length && canEditAvailability && closed !== 'mixed'" :model-value="!closed" :aria-label="$t('cms.open_selected_value_1', { value_1: nouns.units })" color="neutral" :disabled="busy || !manage" @update:model-value="$emit('patch', { closed: !$event })" />
        </div>
        <div v-if="nights.length && canEditAvailability && closed === 'mixed' && manage && pendingClosed === null" class="mt-4 flex gap-2">
          <UButton :label="$t('cms.open_dates')" color="neutral" variant="outline" :disabled="busy" @click="pendingClosed = false" />
          <UButton :label="$t('cms.block_value_1', { value_1: nouns.units })" color="neutral" variant="outline" :disabled="busy" @click="pendingClosed = true" />
        </div>
        <div v-if="pendingClosed !== null" class="mt-4 space-y-3" data-testid="stay-night-confirm">
          <p class="text-sm">{{ $t(pendingClosed ? 'cms_semantics.block_selected_dates' : 'cms_semantics.open_selected_dates', { count: nights.length }) }}</p>
          <div class="flex gap-2">
            <UButton :label="pendingClosed ? $t('cms.block_all_value_1', { value_1: nouns.units }) : $t('cms.open_all_value_1', { value_1: nouns.units })" color="neutral" variant="solid" class="bg-default text-highlighted" :disabled="busy" @click="confirmClosed" />
            <UButton :label="pendingClosed ? $t('cms.keep_dates_open') : $t('cms.keep_dates_blocked')" color="neutral" variant="link" class="text-inverted" :disabled="busy" @click="pendingClosed = null" />
          </div>
        </div>
        <UButton v-if="nights.length && canEditAvailability && closed === true && manage" :label="$t('cms.open_dates')" color="neutral" variant="outline" class="mt-4" :disabled="busy" @click="$emit('patch', { closed: false })" />
        <p v-if="!nights.length && booked.length" class="mt-3 text-sm" data-testid="stay-night-held">{{ heldExplanation }}</p>
        <p v-else-if="!nights.length" class="mt-3 text-sm">{{ $t('cms.no_selected_value_1_falls_on_the_chosen_weekdays', { value_1: nouns.unit }) }}</p>
        <p v-if="heldLine" class="mt-3 text-sm" data-testid="stay-night-booked">{{ heldLine }}</p>
        <UButton v-for="link in stayLinks" :key="link.id" :to="link.to" :label="$t('cms.view_stay')" color="neutral" variant="outline" class="mt-3" />
      </UCard>
      <UButton v-if="addStayTo" :to="addStayTo" :label="$t('cms.add_stay')" icon="i-lucide-plus" color="neutral" variant="outline" class="w-full justify-center rounded-full" :disabled="busy" />
      <div v-if="pricing" class="grid grid-cols-2 gap-3">
        <UButton :label="$t('cms.nightly_price_for_selected_dates')" color="neutral" class="w-full flex-col items-start rounded-xl p-3 text-left" :disabled="busy || !(canEditPrice ?? manage) || !nights.length" @click="$emit('edit', 'price')">
          <span class="block text-sm font-normal">{{ $t('cms.nightly_price') }}</span>
          <span class="mt-1 block text-xl font-semibold">{{ priceLabel }}</span>
        </UButton>
        <UButton :label="$t('cms.minimum_nights')" color="neutral" variant="soft" class="w-full flex-col items-start rounded-xl p-3 text-left" :disabled="busy || !manage || !nights.length" @click="$emit('edit', 'minimum')">
          <span class="block text-sm font-normal">{{ $t('cms.minimum_nights') }}</span>
          <span class="mt-1 block text-xl font-semibold">{{ minimumLabel }}</span>
          <span class="mt-1 block text-xs font-normal text-muted">{{ defaultMinimumLabel }}</span>
        </UButton>
        <div class="col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-xs text-muted">
          <p>{{ basePriceLabel }}</p>
          <UButton v-if="homeEditorTo" :to="`${homeEditorTo}/price`" :label="$t('cms.edit_default_price')" color="neutral" variant="link" size="xs" class="p-0 underline" :disabled="busy" />
        </div>
      </div>
      <UButton v-if="manage && pricing" :label="$t('cms.custom_settings')" trailing-icon="i-lucide-plus" color="neutral" class="w-full justify-between rounded-xl p-3" :disabled="busy || !nights.length" @click="$emit('edit', 'custom')" />
      <p v-else-if="!manage" class="text-sm text-muted">{{ $t('cms.only_owners_and_admins_can_change_these_value_1', { value_1: nouns.units }) }}</p>
    </template>
    <template v-else-if="concern === 'custom'">
      <h2 class="text-xl font-semibold text-highlighted">{{ $t('cms.custom_settings') }}</h2>
      <UButton v-for="item in settingItems" :key="item.concern" :label="item.label" trailing-icon="i-lucide-chevron-right" color="neutral" variant="outline" class="w-full justify-between py-4" :disabled="busy" @click="$emit('edit', item.concern)" />
      <UButton v-if="canEditPrice ?? manage" :label="$t('cms.reset_all_night_settings')" color="error" variant="link" class="px-0" :disabled="busy" @click="$emit('edit', 'reset')" />
      <UButton :label="$t('cms.done')" color="neutral" class="w-full" @click="$emit('cancel')" />
    </template>
    <template v-else>
      <h2 class="text-xl font-semibold text-highlighted">{{ concernTitle }}</h2>
      <template v-if="concern === 'price'">
        <div class="flex gap-1 rounded-full bg-elevated p-1" role="group" :aria-label="$t('cms.price_change')">
          <UButton v-for="mode in PRICE_MODES" :key="mode.value" :label="mode.label" :aria-pressed="priceMode === mode.value" color="neutral" :variant="priceMode === mode.value ? 'solid' : 'ghost'" class="flex-1 justify-center rounded-full" :disabled="busy || mode.value === 'set' && !currency" @click="$emit('priceMode', mode.value)" />
        </div>
        <template v-if="priceMode === 'set'">
          <UFormField :label="currency ? $t('cms.nightly_price_value_1', { value_1: currency }) : $t('cms.nightly_price')">
            <UInput :model-value="draft.price_minor" :placeholder="price === 'mixed' ? $t('cms.mixed_prices') : $t('cms.use_listing_price')" inputmode="decimal" class="w-full" :ui="{ base: 'py-6 text-center text-3xl font-semibold' }" :disabled="busy || !currency" @update:model-value="$emit('field', 'price_minor', String($event))" />
          </UFormField>
          <p class="text-sm text-muted">{{ basePriceLabel }}</p>
        </template>
        <template v-else>
          <UFormField :label="$t('cms.adjust_by_percentage')">
            <UInput :model-value="draft.price_change_percent" type="number" :min="-NIGHT_PRICE_CHANGE_PERCENT" :max="NIGHT_PRICE_CHANGE_PERCENT" step="1" placeholder="0" class="w-full" :ui="{ base: 'py-6 text-center text-3xl font-semibold', trailing: 'pe-6' }" :disabled="busy" @update:model-value="$emit('field', 'price_change_percent', $event == null ? '' : String($event))">
              <template #trailing><span class="text-2xl text-muted">%</span></template>
            </UInput>
          </UFormField>
          <p class="text-sm text-muted">{{ currency ? percentLabel : $t('cms.homes_use_different_currencies_use_adjust_by_percentage_value_1', { value_1: percentLabel }) }}</p>
        </template>
        <UButton :label="$t('cms.restore_listing_price')" color="neutral" variant="link" class="px-0" :disabled="busy" @click="$emit('patch', { price_minor: null })" />
        <p v-if="booked.length" class="text-sm text-muted">{{ $t('cms.existing_bookings_keep_the_price_they_were_booked_at') }}</p>
      </template>
      <template v-else-if="concern === 'minimum'">
        <div class="flex flex-wrap gap-1.5" role="group" :aria-label="$t('cms.minimum_nights_presets')">
          <UButton v-for="preset in minimumPresets" :key="preset.label" :label="preset.label" :aria-pressed="presetChosen(preset.value)" color="neutral" :variant="presetChosen(preset.value) ? 'solid' : 'outline'" class="rounded-full px-3" :disabled="busy" @click="$emit('field', 'min_stay_arrival', preset.value)" />
        </div>
        <UFormField :label="$t('cms.minimum_nights_on_arrival')">
          <UInput :model-value="draft.min_stay_arrival" type="number" min="1" :max="MAX_STAY_NIGHTS" step="1" :placeholder="common('min_stay_arrival') === 'mixed' ? $t('cms.mixed_settings') : $t('cms.use_home_default')" class="w-full" :disabled="busy" @update:model-value="$emit('field', 'min_stay_arrival', $event == null ? '' : String($event))" />
        </UFormField>
        <p v-if="booked.length" class="text-sm text-muted">{{ $t('cms.existing_bookings_keep_the_stay_rules_they_were_booked_with') }}</p>
        <p class="text-sm text-muted">{{ $t('cms.set_a_minimum_stay_for_specific_dates_it_applies_to_arrivals_on', { value_1: homes.length > 1 ? $t('cms.each_home_s_default_stays_on_every_other_night') : $t('cms.the_home_default_of_value_1_value_2_stays_on_every_other', { value_1: homes[0]?.min_nights, value_2: homes[0]?.min_nights === 1 ? $t('cms.night') : $t('cms.nights') }) }) }}</p>
      </template>
      <template v-else-if="concern === 'maximum'">
        <p class="text-sm text-muted">{{ $t('cms.clear_this_override_to_remove_the_night_s_maximum') }}</p>
        <UFormField :label="$t('cms.maximum_nights')">
          <UInput :model-value="draft.max_stay" type="number" min="1" :max="MAX_STAY_NIGHTS" step="1" :placeholder="common('max_stay') === 'mixed' ? $t('cms.mixed_settings') : $t('cms.use_default')" class="w-full" :disabled="busy" @update:model-value="$emit('field', 'max_stay', $event == null ? '' : String($event))" />
        </UFormField>
      </template>
      <template v-else-if="concern === 'arrival'">
        <UFormField v-for="field in arrivalFields" :key="field.key" :label="field.label" :description="common(field.key) === 'mixed' ? $t('cms.mixed_across_the_selected_nights') : undefined">
          <USelect :model-value="draft[field.key]" :items="permissionItems" class="w-full" :disabled="busy" @update:model-value="$emit('field', field.key, String($event))" />
        </UFormField>
      </template>
      <p v-else-if="concern === 'reset'" class="text-sm text-muted">{{ $t('cms.reset_value_1_remove_the_selected_nights_custom_prices_closures_and_stay', { value_1: scope }) }}</p>
      <div class="flex items-center justify-between gap-4 border-t border-default pt-5">
        <UButton :label="$t('cms.cancel')" color="neutral" variant="link" :disabled="busy" @click="$emit('cancel')" />
        <UButton :label="concern === 'reset' ? $t('cms.reset_all_night_settings') : $t('cms.save')" :color="concern === 'reset' ? 'error' : 'neutral'" :loading="busy" :disabled="concern !== 'reset' && !dirty" @click="$emit('save')" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { StayNight } from '~/server/domain/stays'
import type { CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, changeNightPrice } from '~/shared/bookings'
import { isStayNight, type CalendarSlot, type EditorNouns, type NightConcern, type NightDraft, type NightEditField, type NightEditorHome, type NightPriceMode } from '~/composables/useStayNightEditor'
const { t } = useI18n()


const props = defineProps<{
  stayTo: (bookingId: string) => string | undefined
  /** The selected homes, when the rows are homes; a place's days carry no home. */
  homes: NightEditorHome[]
  /** The homes' one currency; null when they differ. */
  currency: CurrencyCode | null
  /** The selected slots a save writes: the weekdays' nights or dates, without held ones, at every row. */
  nights: CalendarSlot[]
  /** The selected slots that are held: shown, never written. */
  booked: CalendarSlot[]
  /** Every selected date, at any row. */
  dates: string[]
  /** The line under the dates: the rows and slots, or the one home's own details. */
  scope: string
  /** Why the selected free slots cannot be booked: a minimum blocks the nights, or the hours close the dates. */
  blocker?: string | null
  /** Where the blocker leads; without one the action asks for the minimum. */
  blockerAction?: { label: string; to?: string } | null
  /** The rows' words: nights at homes, dates at places. */
  nouns: EditorNouns
  /** Nights take prices and stay rules; dates take only open or block. */
  pricing: boolean
  /** What each selected slot reads as, the writable ones or else the held ones. */
  labels: string[]
  /** Why the held slots cannot change, when nothing writable is selected. */
  heldExplanation: string
  /** What the held slots keep, when writable ones are selected beside them. */
  heldLine: string
  /** The weekdays the selected range covers, 0 Sunday to 6 Saturday. */
  rangeWeekdays: number[]
  /** The weekdays chosen; null is every weekday. */
  weekdays: number[] | null
  dateLabel: string
  selectDates?: boolean
  /** The one selected home's own calendar on the first selected night. */
  calendarTo?: { path: string; query: Record<string, string> }
  homeEditorTo?: string
  /** The one selected home's nights as a new stay: the creation page with the home and dates filled in. */
  addStayTo?: { path: string; query: Record<string, string> }
  manage: boolean
  canEditPrice?: boolean
  busy: boolean
  error: string
  notice: string
  result: string
  concern: NightConcern
  draft: NightDraft
  priceMode: NightPriceMode
  dirty: boolean
}>()
const emit = defineEmits<{
  clear: []
  dates: []
  blocker: []
  weekdays: [weekdays: number[] | null]
  edit: [concern: NightConcern]
  cancel: []
  save: []
  field: [field: NightEditField, value: string]
  priceMode: [mode: NightPriceMode]
  patch: [patch: Record<string, boolean | number | null>]
}>()
const WEEK = [1, 2, 3, 4, 5, 6, 0]
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
const PRICE_MODES = [{ value: 'set', get label() { return t('cms.set_price') } }, { value: 'percent', get label() { return t('cms.adjust_by_percentage') } }] as const
const chosenDays = computed<number[]>(() => props.weekdays ?? props.rangeWeekdays)
const applies = (day: number) => chosenDays.value.includes(day)
function toggleWeekday(day: number) {
  const next = applies(day) ? chosenDays.value.filter(value => value !== day) : [...chosenDays.value, day].sort()
  emit('weekdays', props.rangeWeekdays.every(value => next.includes(value)) ? null : next)
}
const list = (words: string[]) => words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
const weekdaySummary = computed(() => t('cms.value_1_value_2_of_value_3_value_4', { value_1: list(WEEK.filter(applies).map(day => WEEKDAY_NAMES[day]!)), value_2: props.dates.filter(date => applies(new Date(`${date}T00:00:00Z`).getUTCDay())).length, value_3: props.dates.length, value_4: props.nouns.units }))
const stayNights = computed(() => props.nights.filter(isStayNight))
const canEditAvailability = computed(() => !stayNights.value.some(night => !night.closed && !night.available))
const stayBooked = computed(() => props.booked.filter(isStayNight))
function common<K extends keyof StayNight>(field: K): StayNight[K] | 'mixed' {
  const first = stayNights.value[0]?.[field]
  return stayNights.value.length === props.nights.length && stayNights.value.length && stayNights.value.every(night => night[field] === first) ? first as StayNight[K] : 'mixed'
}
const money = (value: number) => props.currency ? formatMinorAmount(value, props.currency) : String(value)
const closed = computed(() => { const first = props.nights[0]?.closed; return props.nights.length && props.nights.every(night => night.closed === first) ? first : 'mixed' })
/** A confirmed choice of one state for a selection that is partly open and partly blocked. */
const pendingClosed = ref<boolean | null>(null)
function confirmClosed() {
  emit('patch', { closed: pendingClosed.value! })
  pendingClosed.value = null
}
watch(() => props.nights, () => { pendingClosed.value = null })
const stayIds = computed(() => [...new Set(stayBooked.value.flatMap(night => night.booking_id ? [night.booking_id] : []))])
// The slots a save changes decide the label; a selection of held slots alone says what holds them.
const availabilityLabel = computed(() => {
  const states = new Set(props.labels)
  return states.size === 1 ? [...states][0] : t('cms.mixed_availability')
})
const price = computed(() => props.currency ? common('price_minor') : 'mixed')
const priceLabel = computed(() => price.value === 'mixed' ? t('cms.mixed_prices') : price.value === null ? t('cms.no_price_set') : money(price.value))
const basePriceLabel = computed(() => props.homes.length === 1
  ? t('cms.default_nightly_price_value_1', { value_1: props.homes[0]!.base_price_minor === null ? t('cms.not_set') : money(props.homes[0]!.base_price_minor) })
  : t('cms.default_nightly_prices_are_set_per_home'))
const percentLabel = computed(() => {
  const percent = Number(props.draft.price_change_percent)
  if (!Number.isInteger(percent) || percent === 0) return t('cms.each_night_s_own_price_changes_by_this_percent_from_value_1', { value_1: NIGHT_PRICE_CHANGE_PERCENT, value_2: NIGHT_PRICE_CHANGE_PERCENT })
  const first = stayNights.value[0]?.price_minor
  if (props.currency && typeof first === 'number' && stayNights.value.every(night => night.price_minor === first)) return t('cms.value_1_value_2_on_value_3_value_4', { value_1: money(first), value_2: money(changeNightPrice(first, percent)), value_3: props.nights.length, value_4: props.nights.length === 1 ? t('cms.night') : t('cms.nights') })
  return t('cms.each_night_s_price_value_1_value_2', { value_1: percent > 0 ? '+' : '−', value_2: Math.abs(percent) })
})
const minimum = computed(() => common('min_stay_arrival'))
const minimumLabel = computed(() => minimum.value === 'mixed' ? t('cms.mixed') : `${minimum.value} ${minimum.value === 1 ? t('cms.night') : t('cms.nights')}`)
const homeDefault = computed(() => props.homes.every(home => home.min_nights === props.homes[0]?.min_nights) ? props.homes[0]?.min_nights ?? null : null)
const defaultMinimumLabel = computed(() => homeDefault.value === null ? t('cms.home_defaults_differ_by_home') : t('cms.home_default_value_1_value_2', { value_1: homeDefault.value, value_2: homeDefault.value === 1 ? t('cms.night') : t('cms.nights') }))
const minimumPresets = computed(() => [
  { get label() { return t('cms.1_night') }, value: '1' }, { get label() { return t('cms.3_nights') }, value: '3' }, { get label() { return t('cms.1_week') }, value: '7' },
  { get label() { return homeDefault.value === null ? t('cms.home_default') : t('cms.home_default_value_1', { value_1: homeDefault.value }) }, value: '' },
])
const presetChosen = (value: string) => props.draft.min_stay_arrival === value && (value !== '' || props.dirty)
const concernTitle = computed(() => ({ summary: '', custom: 'Custom settings', price: 'Nightly price for selected dates', minimum: 'Minimum nights', maximum: 'Maximum nights', arrival: 'Check-in and checkout', reset: 'Reset all night settings' })[props.concern])
const stayLinks = computed(() => stayIds.value.flatMap(id => {
  const to = props.stayTo(id)
  return to ? [{ id, to }] : []
}))
const settingItems = [{ concern: 'maximum', get label() { return t('cms.maximum_nights') } }, { concern: 'arrival', get label() { return t('cms.check_in_and_checkout') } }] as const
const arrivalFields = [{ key: 'closed_to_arrival', get label() { return t('cms.allow_check_in') } }, { key: 'closed_to_departure', get label() { return t('cms.allow_checkout') } }] as const
const permissionItems = [{ get label() { return t('cms.keep_each_night_s_setting') }, value: 'keep' }, { get label() { return t('cms.allowed') }, value: 'allow' }, { get label() { return t('cms.not_allowed') }, value: 'block' }]
</script>
