<template>
  <DashboardLeafPanel
    id="product-amenities-add"
    :title="searching ? $t('cms.search_amenities') : $t('cms.add_amenities')"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :save-label="$t('cms.done')"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="save"
  >
    <template #right>
      <UButton v-if="searching" :label="$t('cms.cancel')" :aria-label="$t('cms.cancel_search')" color="neutral" variant="soft" :disabled="p.saving.value" @click="cancelSearch" />
      <UButton v-else icon="i-lucide-search" :aria-label="$t('cms.search_amenities')" color="neutral" variant="soft" square :disabled="p.saving.value" @click="searching = true" />
    </template>

    <template v-if="p.product.value && !p.loadError.value">
      <StayAmenityPicker
        id="amenity-categories"
        v-model="p.form.stay_amenities"
        v-model:searching="searching"
        v-model:filter="activeGroup"
        :disabled="p.saving.value"
      />
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import StayAmenityPicker from '~/components/dashboard/StayAmenityPicker.vue'
import { stayAmenityGroups } from '~/shared/stay-listing'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const initialGroup = route.query.amenity_group
if (initialGroup !== undefined && (typeof initialGroup !== 'string' || !Object.hasOwn(stayAmenityGroups(registryLocale.value), initialGroup))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.unknown_amenity_category') } })
const activeGroup = ref(initialGroup ?? 'all')
const searching = ref(false)
watch(searching, (value) => { if (!value) activeGroup.value = 'all' })
function cancelSearch() { searching.value = false }

async function save() {
  const query = { ...route.query }
  delete query.amenity_group
  await p.save(level.to.value ? router.resolve({ path: router.resolve(level.to.value).path, query }).fullPath : undefined)
}

onBeforeRouteLeave(() => { p.revert() })
</script>
