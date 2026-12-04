<template>
  <div class="space-y-8">
    <template v-if="!concern || concern === 'content'">
      <UFormField :label="$t('cms.name')"><UInput v-model="editor.draft.value.title" :maxlength="100" autofocus class="w-full" :disabled="!editor.manage.value || editor.saving.value" /></UFormField>
      <UFormField :label="$t('cms.message')"><UTextarea v-model="editor.draft.value.body" :maxlength="5000" :rows="8" class="w-full" :disabled="!editor.manage.value || editor.saving.value" /></UFormField>
    </template>
    <template v-if="!concern || concern === 'schedule'">
      <UFormField :label="$t('cms.when_to_send')"><USelect :model-value="trigger" :items="triggers" class="w-full" :disabled="!editor.manage.value || editor.saving.value || !triggers.length" @update:model-value="setTrigger" /></UFormField>
        <UAlert v-if="editor.offeringsError.value" color="error" :title="$t('cms.value_1_could_not_be_loaded', { value_1: scopeLabel })" :description="editor.offeringsError.value" />
        <UFormField :label="scopeLabel"><USelectMenu v-model="selected" :items="offeringItems" value-key="value" multiple :placeholder="$t('cms.select_value_1', { value_1: scopeLabel.toLowerCase() })" class="w-full" :disabled="!editor.manage.value || editor.saving.value || !!editor.offeringsError.value" /></UFormField>
        <template v-if="editor.draft.value.schedule.trigger !== 'booking_received'">
          <UFormField :label="$t('cms.timing')"><USelectMenu :model-value="offset ?? undefined" :items="offsets" value-key="value" :search-input="{ placeholder: $t('cms.search_timing') }" class="w-full" :disabled="!editor.manage.value || editor.saving.value" @update:model-value="setOffset" /></UFormField>
          <UFormField v-if="'local_time' in editor.draft.value.schedule" :label="$t('cms.local_time')"><UInput v-model="editor.draft.value.schedule.local_time" type="time" class="w-full" :disabled="!editor.manage.value || editor.saving.value" /></UFormField>
        </template>
        <p class="text-sm text-muted" role="status">{{ messageScheduleLabel(schedule, editor.vertical.value) }}</p>
        <p class="text-sm text-muted"><template v-if="homesOnly">{{ $t('cms.new_reservation_messages_apply_to_new_reservations_including_airbnb_bookings_received_as') }} </template>{{ $t('cms.failed_messages_remain_visible_for_review') }}</p>
    </template>
  </div>
</template>
<script setup lang="ts">


import { messageScheduleLabel, scheduleVocabulary } from '~/utils/message-schedule-presentation'
import { automaticMessageEditorKey } from './AutomaticMessageEditorPage.vue'
import type { GuestMessageSchedule } from '~/lib/components/workspace/messages/guest-messaging-client'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
import { EXPERIENCE_PRESENTATION } from '~/utils/product-presentation'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()

defineProps<{ concern?: 'content' | 'schedule' }>()
const editor = inject(automaticMessageEditorKey)!
const scopeLabel = computed(() => scheduleVocabulary(editor.vertical.value).scope)
const schedule = computed(() => editor.draft.value.schedule)
const trigger = computed(() => schedule.value.trigger)
// Every offering the workspace takes bookings for; a list of homes alone keeps the homes' words.
const offerings = computed(() => editor.options.value?.offerings ?? [])
const homesOnly = computed(() => offerings.value.length > 0 && offerings.value.every(offering => offering.kind === 'stay'))
const kindLabel = (kind: 'stay' | 'experience' | 'service' | 'table') => kind === 'experience' ? EXPERIENCE_PRESENTATION.itemLabel
  : kind === 'service' ? resolveBookingPresentation('service', 'service', presentationLocale.value).label : kind === 'table' ? resolveBookingPresentation('table', editor.vertical.value, presentationLocale.value).labelPlural : t('cms.home')
const offeringItems = computed(() => offerings.value.map(offering => ({
  label: offering.name, value: offering.id,
  description: [homesOnly.value ? null : kindLabel(offering.kind), offering.timezone].filter(Boolean).join(' · '),
})))
// product_ids names each offering, a location's tables included.
const selected = computed({
  get: () => schedule.value.product_ids,
  set: (values: string[]) => {
    if (!editor.manage.value || editor.saving.value) return
    editor.draft.value.schedule = { ...schedule.value, product_ids: values }
  },
})
const triggers = computed(() => editor.options.value?.triggers.map(trigger => ({ value: trigger.id, label: trigger.label })) ?? [])
// Days anchor to a local time on that day; hours count from the start or end itself.
const offset = computed(() => schedule.value.trigger === 'booking_received' ? null : 'offset_hours' in schedule.value ? `h:${schedule.value.offset_hours}` : `d:${schedule.value.offset_days}`)
const offsets = computed(() => {
  const options = editor.options.value
  if (!options) return []
  const hours = options.offset_hours.map(choice => ({ value: `h:${choice.value}`, label: choice.label }))
  const days = options.offset_days.map(choice => ({ value: `d:${choice.value}`, label: choice.label }))
  return [...days.filter(item => item.value.startsWith('d:-')), ...hours, ...days.filter(item => !item.value.startsWith('d:-'))]
})
function setOffset(value: string) {
  if (!editor.manage.value || editor.saving.value || schedule.value.trigger === 'booking_received') return
  const { product_ids, trigger: event } = schedule.value
  const amount = Number(value.slice(2))
  editor.draft.value.schedule = value.startsWith('h:') ? { trigger: event, offset_hours: amount, product_ids }
    : { trigger: event, offset_days: amount, local_time: 'local_time' in schedule.value ? schedule.value.local_time : '09:00', product_ids }
}
function setTrigger(value: string) {
  if (!editor.manage.value || editor.saving.value) return
  const current = schedule.value
  const { product_ids } = current
  const next: GuestMessageSchedule = value === 'booking_received' ? { trigger: 'booking_received', delay_minutes: 5, product_ids }
    : current.trigger === 'booking_received' ? { trigger: value as 'check_in' | 'check_out', offset_days: 0, local_time: '09:00', product_ids }
      : { ...current, trigger: value as 'check_in' | 'check_out' }
  editor.draft.value.schedule = next
}
</script>
