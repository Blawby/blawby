<template>
  <MemberTimeOffLeaf v-if="control.kind === 'time_off'" :title="document.title" :control="control" />
  <MemberCalendarLeaf v-else-if="control.kind === 'google_calendar'" :document="document" :control="control" @reconnected="emit('saved')" />
  <MemberAvailabilityLeaf v-else :concern="concern" :title="document.title" :control="control" :avatar-size="document.image_size" />
</template>

<script setup lang="ts">
import MemberTimeOffLeaf from './MemberTimeOffLeaf.vue'
import MemberCalendarLeaf from './MemberCalendarLeaf.vue'
import MemberAvailabilityLeaf from './MemberAvailabilityLeaf.vue'
import { WEEKDAYS } from '~/shared/reservation-hours'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { useMemberAvailabilityEditor } from '~/composables/useMemberAvailabilityEditor'

const props = defineProps<{ document: CatalogScreenDocument }>()
const emit = defineEmits<{ saved: [] }>()
const editor = useMemberAvailabilityEditor()
const control = computed(() => {
  const context = props.document.availability_context
  const definition = props.document.schedule_control
  if (!definition || context?.organization_id !== editor.organizationId || context.member_id !== editor.memberId) {
    throw createError({ statusCode: 502, statusMessage: 'The schedule editor membership does not match this workspace.' })
  }
  const base = `/api/organizations/${encodeURIComponent(editor.organizationId)}/members/${encodeURIComponent(editor.memberId)}`
  if (definition.scheduling_path !== `${base}/scheduling` || (definition.kind === 'google_calendar' && definition.calendar_path !== `${base}/calendar`)) {
    throw createError({ statusCode: 502, statusMessage: 'Invalid schedule editor action.' })
  }
  return definition
})
const concern = computed(() => control.value.kind === 'weekly' && control.value.weekday !== undefined
  ? WEEKDAYS[control.value.weekday]! : control.value.kind)
</script>
