<template>
  <StayAccessibilityFeatureEditor
    panel-id="product-accessibility-feature"
    :context-key="`${String(route.params.product_id)}:${feature}`"
    :context-label="p.product.value?.name ?? ''"
    :organization-id="p.organizationId"
    :definition="definition"
    :answer="answer"
    :snapshot-token="p.product.value?.updated_at ?? null"
    :photos="p.photoAssets.value"
    :saving="p.saving.value"
    :load-error="p.loadError.value"
    :error="p.photoError.value"
    :close-to="level.to.value ?? undefined"
    :commit="commit"
    @reset-error="p.photoError.value = null"
  />
</template>

<script setup lang="ts">
import StayAccessibilityFeatureEditor from '~/components/dashboard/StayAccessibilityFeatureEditor.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayHomeAccessibilityDefinitions, isStayHomeAccessibilityFeature } from '~/shared/stay-accessibility'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const level = useRouteLevel()
const feature = computed(() => {
  if (!isStayHomeAccessibilityFeature(route.params.feature)) throw createError({ statusCode: 404, get statusMessage() { return t('cms.accessibility_feature_not_found') } })
  return route.params.feature
})
const definition = computed(() => stayHomeAccessibilityDefinitions(registryLocale.value)[feature.value])
const answer = computed(() => {
  if (!p.product.value?.stay) return null
  const saved = p.product.value.stay.accessibility.find(answer => answer.feature === feature.value)
  if (!saved) throw createError({ statusCode: 500, get statusMessage() { return t('cms.the_listing_accessibility_details_could_not_be_read') } })
  return saved
})
async function commit(value: { available: boolean | null; photo_ids: string[] }, token: string | number) {
  if (typeof token !== 'string') throw new Error(t('cms.the_listing_version_could_not_be_read'))
  return await p.updateStayAccessibility({ feature: feature.value, ...value }, token)
}
watchEffect(() => { if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showNotFound() })
</script>
