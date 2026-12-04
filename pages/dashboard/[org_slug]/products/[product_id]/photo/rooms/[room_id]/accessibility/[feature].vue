<template>
  <StayAccessibilityFeatureEditor
    panel-id="product-room-accessibility-feature"
    :context-key="`${String(route.params.room_id)}:${feature}`"
    :context-label="roomName"
    :organization-id="p.organizationId"
    :definition="definition"
    :answer="answer"
    :snapshot-token="room?.details_version ?? null"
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
import { stayPhotoRoomName, stayPhotoRoomTypes } from '~/shared/stay-photos'
import { stayRoomAccessibilityDefinitions, isStayRoomAccessibilityFeature } from '~/shared/stay-accessibility'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const level = useRouteLevel()
const feature = computed(() => {
  if (!isStayRoomAccessibilityFeature(route.params.feature)) throw createError({ statusCode: 404, get statusMessage() { return t('cms.accessibility_feature_not_found') } })
  return route.params.feature
})
const definition = computed(() => stayRoomAccessibilityDefinitions(registryLocale.value)[feature.value])
const room = computed(() => p.photoRooms.value.find(entry => entry.id === route.params.room_id))
const roomName = computed(() => room.value ? stayPhotoRoomName(room.value, p.photoRooms.value, stayPhotoRoomTypes(registryLocale.value)[room.value.type].label) : '')
const answer = computed(() => {
  if (!room.value || room.value.type !== 'bedroom') return null
  const saved = room.value.accessibility.find(answer => answer.feature === feature.value)
  if (!saved) throw createError({ statusCode: 500, get statusMessage() { return t('cms.the_bedroom_accessibility_details_could_not_be_read') } })
  return saved
})
async function commit(value: { available: boolean | null; photo_ids: string[] }, token: string | number) {
  if (!room.value || typeof token !== 'number') throw new Error(t('cms.the_room_version_could_not_be_read'))
  return await p.updateStayPhotoRoom(room.value.id, { details_version: token, accessibility: { feature: feature.value, ...value } })
}
watchEffect(() => {
  if (room.value && room.value.type !== 'bedroom') showNotFound()
})
</script>
