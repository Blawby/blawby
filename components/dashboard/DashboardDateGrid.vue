<template>
  <section class="space-y-4" :aria-label="grid.title">
    <h2 class="text-xl font-semibold">{{ grid.title }}</h2>
    <div class="grid gap-8" :class="compact ? 'sm:grid-cols-2 xl:grid-cols-3' : undefined">
      <section v-for="month in grid.months" :key="month.key" :data-month="month.key">
        <NuxtLink v-if="compact" :to="month.to" class="mb-3 block text-center font-semibold">{{ month.label }}</NuxtLink>
        <div class="grid grid-cols-7 gap-px" :aria-label="month.label">
          <span v-for="day in grid.weekdays" :key="day" class="truncate text-center text-xs text-muted">{{ compact ? day.slice(0, 2) : day }}</span>
          <div v-for="day in month.days" :key="day.date" :data-day="day.date"
            class="min-w-0 rounded-md border border-default p-1 text-center"
            :class="[day.in_month ? 'text-highlighted' : 'text-muted', day.unavailable ? 'bg-elevated/60' : '', day.today ? 'font-semibold ring-1 ring-inset ring-primary' : '',
              !compact ? 'min-h-12 sm:min-h-20' : 'min-h-8', selected(day.date) || activeDay === day.date ? 'bg-primary/15 ring-1 ring-inset ring-primary' : '']">
            <component :is="selecting ? 'button' : NuxtLink" :type="selecting ? 'button' : undefined" :to="selecting ? undefined : day.to"
              :aria-label="day.accessibility_label" :aria-current="day.today ? 'date' : undefined"
              class="block w-full rounded-xs hover:bg-elevated focus-visible:ring-2" @click="selecting && emit('choose', day.date)">
              <time :datetime="day.date" :class="day.unavailable ? 'line-through' : undefined">{{ day.label }}</time>
              <span v-if="day.entries.length" class="mx-auto block size-1.5 rounded-full bg-primary" aria-hidden="true" />
              <span v-if="!day.entry_rows && !compact" class="hidden sm:block" aria-hidden="true"><span v-for="(entry, index) in day.entries" :key="index" class="block truncate text-xs">{{ entry }}</span></span>
            </component>
            <div v-if="day.entry_rows?.length" class="hidden sm:block">
              <component v-for="row in day.entry_rows" :key="row.id" :is="row.to && !selecting ? NuxtLink : 'p'" :to="selecting ? undefined : row.to"
                class="block truncate text-xs" :class="row.badge?.tone === 'neutral' ? 'text-muted line-through' : ''">{{ row.label }}</component>
              <NuxtLink v-if="day.overflow_label && !selecting" :to="day.to" class="block text-xs text-muted">{{ day.overflow_label }}</NuxtLink>
            </div>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { NuxtLink } from '#components'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
const props = defineProps<{
  grid: NonNullable<CatalogScreenDocument['date_grid']>
  activeDay?: string
  selecting?: boolean
  selection?: { from: string; to: string } | null
}>()
const emit = defineEmits<{ choose: [date: string] }>()
const compact = computed(() => props.grid.months.length > 1)
const selected = (date: string) => props.selection && date >= props.selection.from && date <= props.selection.to
</script>
