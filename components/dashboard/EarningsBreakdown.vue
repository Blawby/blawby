<template>
  <!-- A month's rows, each source led by a dot the colour of its part of the bar; the total closes the list. -->
  <dl class="space-y-3 text-sm" :style="{ '--earnings-accent': presentation.light.accent, '--earnings-accent-dark': presentation.dark.accent }">
    <div v-for="row in rows" :key="row.key" class="flex flex-wrap items-center justify-between gap-2" :class="row.key === 'net' ? 'border-t border-default pt-3 font-semibold text-highlighted' : ''">
      <dt class="flex items-center gap-2.5" :class="row.key === 'net' ? '' : 'text-muted'">
        <span v-if="row.key !== 'net'" class="earnings-dot" :class="tint(row.key) === null ? 'invisible' : ''" :style="{ '--earnings-tint': `${tint(row.key) ?? 0}%` }" aria-hidden="true" />{{ row.label }}
      </dt>
      <dd class="font-semibold">{{ row.display }}</dd>
    </div>
  </dl>
</template>

<script setup lang="ts">
import { earningsSourceTint, type EarningsPerformance } from '~/shared/earnings-display'
import type { DashboardPresentation } from '~/shared/dashboard-presentation'
defineProps<{ rows: EarningsPerformance['breakdown']; presentation: DashboardPresentation }>()
const tint = (key: string) => earningsSourceTint(key === 'captured_amount' ? 'paid' : key.replace(/^channel_/, ''))
</script>

