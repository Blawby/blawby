<template>
  <DashboardIndexPanel id="product-guest-safety" :title="$t('cms.guest_safety')" :lead="$t('cms.these_safety_details_appear_on_your_listing')" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="!level.child.value && (p.loadError.value || p.saveError.value)" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.loadError.value || p.saveError.value || ''" />
    <EditorNavigationList
      v-if="p.product.value?.kind === 'stay' && !p.loadError.value"
      :groups="groups"
      :active-item="level.child.value"
      class="[&_.group]:border-0 [&_.group]:py-6 [&_.font-semibold]:font-normal [&_.font-semibold]:text-base [&_.line-clamp-2]:whitespace-pre-line [&_.line-clamp-2]:break-words"
    />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { staySafetySections, staySafetyLines, stayAlarmLines, type StaySafetySection } from '~/shared/stay-safety'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const groups = computed<EditorNavigationGroup[]>(() => [{ id: 'guest-safety', items: (Object.keys(staySafetySections(registryLocale.value)) as StaySafetySection[]).map((section) => {
  const product = p.product.value
  const lines = product ? [
    ...staySafetyLines(product.details, { section, includeNo: true }, registryLocale.value),
    ...(section === 'devices' ? stayAlarmLines(product.stay!.amenity_answers, product.details, undefined, registryLocale.value) : []),
  ] : []
  return { id: section, label: staySafetySections(registryLocale.value)[section].label, get summary() { return lines.join('\n') || t('cms.not_provided') }, placeholder: !lines.length, to: p.sectionPath(`guest-safety/${section}`) }
}) }])
watchEffect(() => {
  if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
</script>
