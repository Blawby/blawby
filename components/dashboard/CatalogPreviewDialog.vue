<template>
  <DashboardContentPreview v-if="document" v-model:open="previewOpen" :title="document.preview_title ?? ''" :content-title="document.title" :src="document.preview_url ?? null" :public-url="null" :viewport="previewViewport"
    :error="previewFailure" @update:viewport="changePreviewViewport" />
</template>

<script setup lang="ts">
import DashboardContentPreview from '~/components/dashboard/DashboardContentPreview.vue'
import { useDashboardContentPreview } from '~/composables/useDashboardContentPreview'
import { catalogScreenDocumentSchema } from '~/shared/catalog-screen'

/** The guest-page preview of the document at `endpoint`, read only while the route says `editMode=preview`: a leaf under the document opens it too. */
const props = defineProps<{ endpoint: string }>()
const route = useRoute()
const { data: document } = await useAsyncData(() => 'catalog-preview:' + props.endpoint, async () => route.query.editMode === 'preview'
  ? catalogScreenDocumentSchema.parse(await applicationFetch(props.endpoint, { validate: isRecord })) : null, { watch: [() => route.query.editMode] })
const { previewOpen, previewViewport, previewFailure, changePreviewViewport } = useDashboardContentPreview(() => document.value?.preview_error)
</script>
