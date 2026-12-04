<template>
  <DashboardLeafPanel :id="`booking-schedule-${route.params.weekday}`" :title="day?.label ?? ''" :lead="lead" :saving="p.saving.value" :disabled="!p.product.value || !valid || !dirty || Boolean(scopeError || p.scheduleError.value)" :error="p.loadError.value ?? p.saveError.value ?? scopeError ?? p.scheduleError.value ?? ''" @cancel="p.revert" @save="save">
    <UButton v-if="scopeError" :to="chooseLocationPath" color="neutral" variant="outline">{{ $t('cms.choose_value_1', { value_1: legal ? $t('cms.an_office') : $t('cms.a_location') }) }}</UButton>
    <div v-else-if="day && p.product.value" class="space-y-4">
      <div v-for="(slot, index) in slots" :key="index" class="flex items-end gap-3">
        <UFormField :label="$t('cms.start_time_value_1', { value_1: index + 1 })" class="flex-1">
          <UInput v-model="slot.start_time" type="time" step="60" class="w-full" />
        </UFormField>
        <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="$t('cms.remove_start_time_value_1', { value_1: index + 1 })" @click="p.removeSlot(slot)" />
      </div>
      <UButton icon="i-lucide-plus" color="neutral" variant="outline" :label="$t('cms.add_a_start_time')" @click="p.addSlot(day.value)" />
    </div>
    <UButton v-if="p.saveError.value" class="mt-6" color="neutral" variant="outline" :loading="recovering" @click="useSavedSchedule">{{ $t('cms.use_saved_values') }}</UButton>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey, scheduleSlotValid } from '~/components/dashboard/ProductEditorPage.vue'
import { timezoneLabel } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const router = useRouter()
const level = useRouteLevel()
const chooseLocationPath = computed(() => router.resolve({ path: router.resolve(p.sectionPath('booking/schedule')).path, query: { ...route.query, location_id: undefined } }).fullPath)
const day = computed(() => p.weekdays.find(day => day.label.toLowerCase() === route.params.weekday))
const slots = computed(() => day.value ? p.slotsFor(day.value.value) : [])
const legal = computed(() => p.product.value?.kind === 'service')
const scopeError = computed(() => !p.locationId.value || p.location.value?.status !== 'active' ? t('cms.choose_an_active_value_1_before_editing_repeating_times', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.physical_location') }) : null)
const lead = computed(() => `These times repeat every ${day.value?.label ?? 'week'}${p.location.value ? ` in ${timezoneLabel(p.location.value.timezone)}` : ''}. Removing a time leaves appointments with booking history unchanged.`)
const valid = computed(() => slots.value.every(scheduleSlotValid) && new Set(slots.value.map(slot => slot.start_time)).size === slots.value.length)
const dirty = computed(() => day.value && JSON.stringify(slots.value) !== JSON.stringify(p.savedSlotsFor(day.value.value)))
const recovering = ref(false)
async function useSavedSchedule() {
  recovering.value = true
  try {
    await p.reloadSchedule()
    p.revert()
  } catch (error) { p.saveError.value = getErrorMessage(error, t('cms.the_saved_schedule_could_not_be_loaded')) }
  finally { recovering.value = false }
}
watchEffect(() => {
  // A table has no weekly times: its location's hours seat it.
  if (level.mode.value !== 'yield' && (!day.value || p.product.value?.kind === 'table' || (p.product.value && !p.loadError.value && !p.product.value.booking))) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
watch(() => route.params.weekday, () => p.revert())
onBeforeRouteLeave(() => { p.revert() })
function save() { if (day.value && !scopeError.value) return p.save(level.to.value ?? undefined, day.value.value) }
</script>
