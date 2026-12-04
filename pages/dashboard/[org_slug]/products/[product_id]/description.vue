<template>
  <DashboardIndexPanel v-if="isStay" id="product-description" :title="$t('cms.description')" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.loadError.value || p.saveError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.loadError.value || p.saveError.value || ''" />
    <EditorNavigationList
      v-if="p.product.value && !p.loadError.value"
      :groups="groups"
      :active-item="level.child.value"
      class="[&_.group]:border-0 [&_.group]:py-6 [&_.font-semibold]:font-normal [&_.font-semibold]:text-base [&_.line-clamp-2]:whitespace-pre-line [&_.line-clamp-2]:break-words"
    />
  </DashboardIndexPanel>
  <DashboardDocumentLeaf v-else id="product-description" :document="p.fieldDocuments.value.description ?? null"
    :failure="p.loadError.value" :reload-document="p.reload" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { productDetailFields, STAY_DESCRIPTION_DETAIL_KEYS } from '~/shared/product-details'

definePageMeta({ layout: 'dashboard' })

const { t, locale } = useI18n()
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const isStay = computed(() => p.product.value?.kind === 'stay')
const descriptionFields = computed(() => productDetailFields('stay', locale.value).filter(field => (STAY_DESCRIPTION_DETAIL_KEYS as readonly string[]).includes(field.key)))
const groups = computed<EditorNavigationGroup[]>(() => [{
  id: 'description',
  items: [
    { id: 'listing-description', get label() { return t('cms.listing_description') }, summary: p.product.value?.description || undefined, to: p.sectionPath('description/listing-description') },
    ...descriptionFields.value.map(field => {
      const value = p.product.value?.details[field.key]
      return { id: field.key, label: field.name, summary: typeof value === 'string' ? value : undefined, to: p.sectionPath(`description/${field.key}`) }
    }),
  ],
}])

watchEffect(() => {
  if (p.product.value && !p.loadError.value && !isStay.value && level.child.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})

onBeforeRouteLeave(() => { if (isStay.value) p.revert() })
</script>
