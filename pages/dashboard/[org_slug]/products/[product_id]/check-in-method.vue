<template>
  <DashboardIndexPanel id="product-check-in-method" :title="$t('cms.check_in_method')" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.arrivalError.value || p.saveError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.arrivalError.value || p.saveError.value || ''" />
    <div v-if="p.arrivalHome.value && !p.arrivalError.value" class="space-y-12">
      <div class="flex items-start gap-6">
        <div class="min-w-0 flex-1">
          <h2 class="text-lg font-medium text-highlighted">{{ method?.label || $t('cms.how_will_guests_get_inside') }}</h2>
          <p v-if="method" class="mt-2 text-base text-muted">{{ method.description }}</p>
        </div>
        <UButton :to="p.sectionPath('check-in-method/method')" :label="method ? $t('cms.edit') : $t('cms.add')" :aria-label="$t('cms.choose_check_in_method')" color="neutral" variant="link" :disabled="p.saving.value || !p.arrivalManage.value" class="shrink-0 underline" />
      </div>
      <div class="flex items-start gap-6">
        <div class="min-w-0 flex-1">
          <h2 class="text-lg font-medium text-highlighted">{{ $t('cms.check_in_instructions') }}</h2>
          <p v-if="p.arrivalHome.value.check_in_instructions" class="mt-2 whitespace-pre-line break-words text-base text-muted">{{ p.arrivalHome.value.check_in_instructions }}</p>
          <p v-else class="mt-2 text-base text-muted">{{ $t('cms.add_the_details_guests_need_to_get_inside') }}</p>
        </div>
        <UButton :to="p.sectionPath('check-in-method/instructions')" :label="p.arrivalHome.value.check_in_instructions ? $t('cms.edit') : $t('cms.add')" :aria-label="$t('cms.edit_check_in_instructions')" color="neutral" variant="link" :disabled="p.saving.value || !p.arrivalManage.value" class="shrink-0 underline" />
      </div>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayCheckInMethods } from '~/shared/stay-listing'
const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const method = computed(() => p.arrivalHome.value?.check_in_method ? stayCheckInMethods(registryLocale.value)[p.arrivalHome.value.check_in_method] : null)
</script>
