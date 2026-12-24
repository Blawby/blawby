<template>
  <!-- A picture behind the block's words, where its settings place it. Its parent is positioned and isolated, so this sits above the block's band and under its content. -->
  <img
    v-if="picture?.public_url"
    :src="picture.public_url"
    alt=""
    aria-hidden="true"
    loading="lazy"
    decoding="async"
    class="pointer-events-none absolute -z-10 max-w-none"
    :class="placement"
    :style="{ opacity: opacity / 100, objectPosition: objectPosition }"
  >
</template>

<script setup lang="ts">
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockMedia, blockBackground } from '~/utils/tenant-page-block-data'

const props = defineProps<{ block: TenantPageBlock }>()
const picture = computed(() => blockMedia(props.block, 'background')[0] ?? null)
const settings = computed(() => blockBackground(props.block))
const opacity = computed(() => settings.value.opacity)
const objectPosition = computed(() => settings.value.position.replace('_', ' '))

// Fill covers the block; full width runs edge to edge at the top, middle or bottom; a third sits in its corner or edge.
const placement = computed(() => {
  const { size, position } = settings.value
  if (size === 'cover') return 'inset-0 size-full object-cover'
  const vertical = position.startsWith('top') ? 'top-0' : position.startsWith('bottom') ? 'bottom-0' : 'top-1/2 -translate-y-1/2'
  if (size === 'full_width') return `inset-x-0 w-full object-contain ${vertical}`
  const horizontal = position.endsWith('right') ? 'right-0' : position.endsWith('left') ? 'left-0' : 'left-1/2 -translate-x-1/2'
  return `w-1/3 object-contain ${vertical} ${horizontal}`
})
</script>
