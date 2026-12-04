<template>
  <UEmpty :role="failure ? 'alert' : undefined">
    <template v-if="art" #leading>
      <img :src="art" alt="" aria-hidden="true" :width="size" :height="size" class="object-contain" decoding="async">
    </template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.body" #body><slot name="body" /></template>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </UEmpty>
</template>

<script setup lang="ts">
import { getErrorIllustration } from '~/utils/errors'

const props = withDefaults(defineProps<{ illustration?: string, failure?: unknown, size?: number }>(), { size: 112 })
const art = computed(() => props.illustration ?? (props.failure ? getErrorIllustration(props.failure) : undefined))
</script>
