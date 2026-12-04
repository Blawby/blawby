<template>
  <UButton color="neutral" variant="outline" size="lg" block :ui="{ base: 'justify-start' }" :loading="loading" :disabled="disabled" @click="$emit('activate')">
    <AuthGoogleMark class="size-5 shrink-0" />
    {{ label }}
    <UBadge v-if="lastUsed" color="primary" variant="soft" size="sm" class="ml-auto shrink-0">{{ $t('cms.last_used') }}</UBadge>
  </UButton>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{ label?: string; lastUsed?: boolean; loading?: boolean; disabled?: boolean }>(), {lastUsed: false, loading: false, disabled: false})
const { t } = useI18n()
const label = computed(() => props.label === undefined ? t('cms.default_continue_with_google') : props.label)

defineEmits<{ activate: [] }>()
</script>
