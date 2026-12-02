<template>
  <!-- One closure, or one date with its own hours. -->
  <div class="space-y-6">
    <template v-if="entry.kind === 'closure'">
      <UFormField :label="$t('cms.closed_from')"><UInput v-model="entry.starts_on" type="date" class="w-full" /></UFormField>
      <UFormField :label="$t('cms.last_closed_date')" :help="$t('cms.leave_empty_for_an_indefinite_closure')"><UInput :model-value="entry.ends_on ?? ''" type="date" class="w-full" @update:model-value="entry.ends_on = String($event) || null" /></UFormField>
    </template>
    <template v-else>
      <UFormField :label="$t('cms.date')"><UInput v-model="entry.date" type="date" class="w-full" /></UFormField>
      <p class="text-sm text-muted">{{ $t('cms.these_hours_replace_regular_hours_for_this_date_no_periods_means_closed') }}</p>
      <div v-for="(period, index) in entry.periods" :key="index" class="space-y-4 border-b border-default pb-6">
        <div class="flex items-end gap-3">
          <UFormField :label="$t('cms.opens_at')" class="flex-1"><UInput v-model="period.open_time" type="time" class="w-full" /></UFormField>
          <UFormField :label="$t('cms.closes_at')" class="flex-1"><UInput v-model="period.close_time" type="time" class="w-full" /></UFormField>
          <UButton color="neutral" variant="ghost" :label="$t('cms.remove_period')" @click="entry.periods.splice(index, 1)" />
        </div>
        <SettingRow :model-value="period.close_day_offset === 1" :label="$t('cms.closes_next_day')" @update:model-value="period.close_day_offset = $event ? 1 : 0" />
      </div>
      <UButton icon="i-lucide-plus" color="neutral" variant="soft" class="rounded-full" :label="$t('cms.add_period')" @click="entry.periods.push({ open_time: '09:00', close_time: '17:00', close_day_offset: 0 })" />
    </template>
    <UFormField :label="$t('cms.guest_message')"><UTextarea :model-value="entry.note ?? ''" :rows="3" class="w-full" @update:model-value="entry.note = String($event) || null" /></UFormField>
  </div>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import type { SpecialHoursEntry } from './hours'

const entry = defineModel<SpecialHoursEntry>('entry', { required: true })
</script>
