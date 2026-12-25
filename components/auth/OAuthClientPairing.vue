<template>
  <!-- The app asking for access beside Blawby, on both OAuth screens; the logo is the one the client registered. -->
  <div class="mb-6 flex items-center gap-3">
    <div class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-default bg-elevated">
      <img v-if="clientIcon" :src="clientIcon" :alt="clientName || ''" width="40" height="40" class="size-full object-cover">
      <PlatformIcon v-else name="link" class="size-4 text-muted" />
    </div>
    <PlatformIcon name="arrow-right-left" class="size-4 text-dimmed" />
    <img src="/platform/blawby.svg" alt="Blawby" width="40" height="40" class="size-10 rounded-lg">
  </div>
</template>

<script setup lang="ts">
defineProps<{ clientName: string | null; clientIcon: string | null }>()
</script>
