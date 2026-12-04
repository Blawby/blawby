<template>
  <UContextMenu :items="menu">
    <div
      ref="row"
      class="group relative touch-pan-y overflow-hidden rounded-xl"
      @pointerdown.capture="swiped = false"
      @click.capture="swallowSwipeClick"
    >
      <div
        v-if="offset > 0"
        class="absolute inset-y-0 left-0 flex items-center justify-center rounded-xl bg-primary text-inverted"
        :style="{ width: `${offset}px` }"
        aria-hidden="true"
      >
        <UIcon :name="options[0]?.icon" class="size-6" />
      </div>
      <div :style="offset ? { transform: `translateX(${offset}px)` } : undefined" :class="isSwiping ? undefined : 'transition-transform duration-200 motion-reduce:transition-none'">
        <slot />
      </div>
    </div>
  </UContextMenu>
</template>

<script setup lang="ts">
import { usePointerSwipe } from '@vueuse/core'

import type { DashboardLayoutNode, DashboardLayoutAction } from '~/shared/dashboard-layout'

const props = defineProps<{ options: NonNullable<DashboardLayoutNode['options']> }>()
const emit = defineEmits<{ action: [DashboardLayoutAction] }>()
const menu = computed(() => props.options.map(option => ({
  label: option.label, icon: option.icon, onSelect: () => emit('action', option.action),
})))

const COMMIT = 88
const row = useTemplateRef<HTMLElement>('row')
const offset = ref(0)
const swiped = ref(false)
const { distanceX, isSwiping } = usePointerSwipe(row, {
  pointerTypes: ['touch'],
  threshold: 12,
  onSwipe() {
    offset.value = Math.max(0, Math.min(-distanceX.value, (row.value?.offsetWidth ?? 0) / 2))
    if (offset.value > 0) swiped.value = true
  },
  onSwipeEnd() {
    const first = props.options[0]
    if (first && offset.value >= COMMIT) emit('action', first.action)
    offset.value = 0
  },
})
// The release that ends a swipe is not a tap on the conversation.
function swallowSwipeClick(event: MouseEvent) {
  if (!swiped.value) return
  swiped.value = false
  event.preventDefault()
  event.stopPropagation()
}
</script>
