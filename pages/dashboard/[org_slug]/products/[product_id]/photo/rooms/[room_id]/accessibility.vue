<template>
  <DashboardIndexPanel id="product-room-accessibility" :title="$t('cms.accessibility_features')" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.loadError.value || p.photoError.value" class="mb-6" color="error" variant="soft" :description="p.loadError.value || p.photoError.value || ''" />
    <EditorNavigationList v-if="room" :groups="groups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayRoomAccessibilityDefinitions } from '~/shared/stay-accessibility'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const router = useRouter()
const level = useRouteLevel()
const room = computed(() => p.photoRooms.value.find(entry => entry.id === route.params.room_id))
const groups = computed<EditorNavigationGroup[]>(() => [{ id: 'room-accessibility', items: (room.value?.accessibility ?? []).map(answer => ({
  id: answer.feature,
  label: stayRoomAccessibilityDefinitions(registryLocale.value)[answer.feature].label,
  get summary() { return answer.available === null ? t('cms.add_details') : answer.available ? `${answer.photo_ids.length} ${answer.photo_ids.length === 1 ? t('cms.photo_55c64d') : t('cms.photos')}` : t('cms.not_available') },
  placeholder: answer.available === null,
  to: `${level.path.value}/${answer.feature}`,
})) }])
watch(room, () => {
  if (room.value && room.value.type !== 'bedroom') showError(createError({ statusCode: 404, get statusMessage() { return t('cms.bedroom_not_found') } }))
}, { immediate: true })
</script>
