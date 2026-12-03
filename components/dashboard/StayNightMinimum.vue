<template>
  <span v-if="isDefault" class="text-[11px] leading-tight text-muted sm:text-xs">{{ $t('cms.default_minimum_value_1_value_2', { value_1: nights, value_2: nights === 1 ? $t('cms.night') : $t('cms.nights') }) }}</span>
  <span v-else role="img" :aria-label="nightMinimumLabel(nights, presentationLocale)" :title="$t('cms.value_1_night_minimum_for_arrivals_on_this_date', { value_1: nights })" class="h-4 shrink-0 self-start whitespace-nowrap text-[10px] font-medium leading-4 tabular-nums"> {{ $t('cms.min_value_1', { value_1: nights }) }}
  </span>
</template>

<script setup lang="ts">


import { nightMinimumLabel } from '~/composables/useStayNightEditor'
const { locale: presentationLocale } = useI18n()

defineProps<{ nights: number; isDefault?: boolean }>()
</script>
