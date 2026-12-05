<template>
  <DashboardContentPreview v-model:open="previewOpen" :title="title" :content-title="title" :src="src" :public-url="null" :viewport="previewViewport" :error="previewFailure"
    @update:viewport="changePreviewViewport" />
</template>

<script setup lang="ts">
import DashboardContentPreview from '~/components/dashboard/DashboardContentPreview.vue'
import { useDashboardContentPreview } from '~/composables/useDashboardContentPreview'

/** A document's guest-page preview, open while the route says `editMode=preview`. */
defineProps<{ title: string; src: string }>()
const { previewOpen, previewViewport, previewFailure, changePreviewViewport } = useDashboardContentPreview(() => null)
</script>
