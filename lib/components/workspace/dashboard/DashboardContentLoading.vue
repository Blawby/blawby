<template>
  <div class="flex h-32 w-full items-center justify-center" role="status" :aria-label="label">
    <span class="relative grid size-14 place-items-center" aria-hidden="true">
      <img src="/images/empty-states/loading.webp" alt="" width="48" height="48" class="size-12 object-contain">
      <span class="absolute inset-0 animate-spin rounded-full border-2 border-default border-t-muted motion-reduce:animate-none" />
    </span>
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{ label?: string }>(), {})
const { t } = useI18n()
const label = computed(() => props.label === undefined ? t('cms.loading') : props.label)

</script>
