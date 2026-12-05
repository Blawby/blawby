<template>
  <!--
    One weekday: whether it is open, then its opening periods. A day with no
    periods is closed; Closed is an answer the owner gives, not something read
    off an empty day, so a week that has never been answered shows its times.
  -->
  <div>
    <SettingRow :model-value="!closed" :label="closed ? (control?.labels.closed ?? $t('cms_semantics.business_closed')) : (control?.labels.open ?? $t('cms_semantics.business_open'))" @update:model-value="setOpen" />
    <div v-if="!closed" class="space-y-4 pt-6">
      <div v-for="period in periods" :key="period.index" class="flex items-end gap-3">
        <template v-if="isFullDayOpeningPeriod(period.value)">
          <p class="flex-1 py-3 text-base text-highlighted">{{ control?.labels.all_day ?? $t('cms.open_24_hours') }}</p>
          <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" square :aria-label="control?.labels.remove_all_day ?? $t('cms.remove_open_24_hours')" @click="removePeriod(period.index)" />
        </template>
        <template v-else>
          <UFormField :label="control?.labels.start ?? $t('cms.opens_at')" class="flex-1">
            <UInput :model-value="pointTime(period.value.open)" type="time" class="w-full" @update:model-value="setTime(period.index, 'open', String($event))" />
          </UFormField>
          <UFormField :label="control?.labels.end ?? $t('cms.closes_at')" class="flex-1">
            <UInput :model-value="pointTime(period.value.close!)" type="time" class="w-full" @update:model-value="setTime(period.index, 'close', String($event))" />
          </UFormField>
          <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" square :aria-label="control?.labels.remove ?? $t('cms.remove_this_opening_period')" @click="removePeriod(period.index)" />
        </template>
      </div>
      <p v-if="overnight" class="text-sm text-muted">{{ control?.labels.overnight ?? $t('cms.closes_after_midnight_the_following_day') }}</p>
      <UButton v-if="!allDay" icon="i-lucide-plus" color="neutral" variant="soft" class="rounded-full" :label="control?.labels.add ?? $t('cms.add_hours')" @click="addPeriod" />
    </div>
  </div>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { isFullDayOpeningPeriod, TIME_PATTERN, toMinutes, toTimeString, weeklyHoursForEditing, type WeekPoint } from '~/shared/reservation-hours'
import type { LocationHoursForm } from './hours'

const form = defineModel<LocationHoursForm>('form', { required: true })
const props = defineProps<{ day: number; control?: CatalogScreenDocument['location_hours'] }>()

const displayedHours = computed(() => {
  const hours = form.value.hours
  if (props.control?.kind === 'weekly' && hours?.periods.length === 1 && !hours.periods[0]!.close) return props.control.opening_hours
  return weeklyHoursForEditing(hours)
})
const periods = computed(() => (displayedHours.value?.periods ?? [])
  .map((value, index) => ({ value, index }))
  .filter(entry => entry.value.open.day === props.day))
const allDay = computed(() => periods.value.some(period => isFullDayOpeningPeriod(period.value)))
const overnight = computed(() => periods.value.some(period => period.value.close && period.value.close.day !== period.value.open.day && !isFullDayOpeningPeriod(period.value)))

// Unanswered hours (null) read as open, so the owner fills in times rather
// than switching seven days on; answered hours with nothing today read closed.
const closed = ref(form.value.hours !== null && !periods.value.length)
// A new draft — loaded, saved and refreshed, or discarded — answers afresh.
// Edits change the same hours object, so they keep an open day with no times open.
watch(() => form.value.hours, (hours, previous) => {
  if (hours !== previous) closed.value = hours !== null && !periods.value.length
})

function ensureHours() {
  const source = displayedHours.value
  if (!source) form.value.hours = { periods: [] }
  else if (source !== form.value.hours) form.value.hours = structuredClone(toRaw(source))
  return form.value.hours!
}

function setOpen(open: boolean) {
  closed.value = !open
  const hours = ensureHours()
  if (!open) hours.periods = hours.periods.filter(period => period.open.day !== props.day)
  else if (!periods.value.length) addPeriod()
}

function addPeriod() {
  const hours = ensureHours()
  const day = props.day
  const later = periods.value.length > 0
  const point = (time: string) => {
    const minutes = toMinutes(time)
    return { day, hour: Math.floor(minutes / 60), minute: minutes % 60 }
  }
  const open = point(later ? props.control?.second_start ?? '18:00' : props.control?.default_start ?? '09:00')
  const close = point(later ? props.control?.second_end ?? '22:00' : props.control?.default_end ?? '17:00')
  if (close.hour * 60 + close.minute <= open.hour * 60 + open.minute) close.day = (day + 1) % 7
  hours.periods.push({ open, close })
}

function removePeriod(index: number) {
  ensureHours().periods.splice(index, 1)
  // An empty day saves as closed, so the switch has to say so.
  if (!periods.value.length) closed.value = true
}

const pointTime = (point: WeekPoint) => toTimeString(point.hour * 60 + point.minute)

// A bar that opens at 18:00 and closes at 01:00 closes on the next day. The
// owner should not have to say so: the stored close day follows the times.
function setTime(index: number, end: 'open' | 'close', value: string) {
  if (!TIME_PATTERN.test(value)) return
  const period = ensureHours().periods[index]
  if (!period?.close) throw new Error('The opening period could not be edited')
  const minutes = toMinutes(value)
  period[end].hour = Math.floor(minutes / 60)
  period[end].minute = minutes % 60
  const opens = period.open.hour * 60 + period.open.minute
  const closes = period.close.hour * 60 + period.close.minute
  period.close.day = closes <= opens ? (period.open.day + 1) % 7 : period.open.day
}
</script>
