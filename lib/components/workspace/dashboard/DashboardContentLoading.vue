<template>
  <div class="flex h-32 w-full items-center justify-center" role="status" :aria-label="label">
    <UIcon :name="appConfig.ui.icons.loading" class="size-5 animate-spin motion-reduce:animate-none text-muted" aria-hidden="true" />
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ label?: string }>(), { label: 'Loading' })
const appConfig = useAppConfig()
</script>
