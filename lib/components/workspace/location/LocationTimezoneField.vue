<template>
  <UFormField :label="labels?.input ?? label" required>
    <USelectMenu v-model="timezone" :aria-label="labels?.input ?? label" :items="options" value-key="value" :filter-fields="['label', 'value']" :placeholder="labels?.placeholder ?? $t('cms.choose_a_city')" :search-input="{ placeholder: labels?.search ?? $t('cms.search_by_city_e_g_bangkok') }" class="w-full" />
  </UFormField>
</template>

<script setup lang="ts">
import { TIMEZONE_OPTIONS, timezoneLabel } from '~/utils/timezone'

const props = defineProps<{ label?: string; labels?: Record<string, string>; items?: Array<{ value: string; label: string }> }>()
const { t } = useI18n()
const label = computed(() => props.label ?? t('cms.default_time_zone'))
const timezone = defineModel<string>({ required: true })
// Keep an existing explicit zone selectable, including UTC and ICU aliases.
const options = computed(() => props.items ?? [...new Set([...(timezone.value ? [timezone.value] : []), ...TIMEZONE_OPTIONS])].map(value => ({ value, label: timezoneLabel(value) })))
</script>
