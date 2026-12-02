<template>
  <DashboardIndexPanel id="product-cancellation" :title="p.sectionLabels.cancellation" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading
        :to="router.resolve({ path: level.path.value, query: route.query }).fullPath"
        :disabled="p.saving.value"
      />
    </template>
    <UAlert
      v-if="p.loadError.value || p.saveError.value"
      class="mb-6"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :description="p.loadError.value || p.saveError.value || ''"
    />
    <EditorNavigationList
      v-if="p.product.value && !p.loadError.value"
      :groups="groups"
      :active-item="level.child.value"
      variant="cards"
      class="[&_a]:p-6 [&_a]:shadow-none [&_a:not([aria-current=page])]:border-default"
    >
      <template #summary="{ item }">
        <span class="block text-sm">{{ item.summary }}</span>
        <span class="mt-2 block text-lg font-semibold text-highlighted">{{ selectedPolicy(item.id) }}</span>
      </template>
    </EditorNavigationList>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayCancellationPolicies, stayLongTermCancellationPolicies } from '~/shared/stay-listing'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const groups = computed(() => [{ id: 'cancellation', items: [
  { id: 'standard', get label() { return t('cms.short_term_stays') }, get summary() { return t('cms.for_less_than_28_nights') }, to: p.sectionPath('cancellation/standard') },
  { id: 'long-term', get label() { return t('cms.long_term_stays') }, get summary() { return t('cms.for_28_nights_or_more') }, to: p.sectionPath('cancellation/long-term') },
] }])

function selectedPolicy(period: string): string {
  if (period === 'standard') {
    const policy = p.form.stay_cancellation_policy
    return policy ? stayCancellationPolicies(registryLocale.value)[policy].label : 'Not set'
  }
  const policy = p.form.stay_long_term_cancellation_policy
  return policy ? stayLongTermCancellationPolicies(registryLocale.value)[policy].label : 'Not set'
}
</script>
