<template>
  <DashboardIndexPanel id="product-all-photos" :title="title">
    <template #leading><DashboardNavbarLeading :disabled="p.saving.value" /></template>
    <UAlert v-if="props.roomId && !room && p.photoError.value" color="error" variant="soft" :description="p.photoError.value" />
    <DashboardGridEditor
      v-if="!props.roomId || room"
      v-model:selecting="selecting"
      v-model:selected="selectedIds"
      :items="items"
      :title="$t('cms.photos_5e3147')"
      :error="p.loadError.value || p.photoError.value"
      :empty-title="$t('cms.add_your_first_photo')"
      empty-illustration="/images/empty-states/photos.webp"
      :add-label="$t('cms.add_photos')"
      :manage-label="$t('cms.manage_photos')"
      :remove-label="$t('cms.remove_selected_photos')"
      :selection-title="$t('cms.select_photos')"
      :grid-class="room && level.mode.value === 'pair' ? 'grid grid-cols-2 gap-4' : 'grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'"
      :removing="p.saving.value"
      @remove-many="removePhotos"
    >
      <template #add-action>
        <UButton v-if="room" icon="i-lucide-plus" :aria-label="$t('cms.add_photos')" color="neutral" variant="soft" square :disabled="p.saving.value" @click="openAdd" />
        <MediaPicker v-else :organization-id="p.organizationId" accept="image" :title="$t('cms.add_photos')" :disabled="p.saving.value || changed" @change="addPhoto">
          <span class="inline-flex size-10 items-center justify-center rounded-full bg-elevated text-highlighted"><UIcon name="i-lucide-plus" class="size-5" /><span class="sr-only">{{ $t('cms.add_photos') }}</span></span>
        </MediaPicker>
      </template>
      <template #tile="{ item }">
        <div class="relative size-full overflow-hidden bg-elevated">
          <img v-if="mediaStillUrl(item.photo)" :src="mediaStillUrl(item.photo) || undefined" :alt="item.photo.alt_text || ''" class="size-full object-cover" loading="lazy" decoding="async">
          <span v-else class="flex size-full items-center justify-center bg-elevated"><UIcon name="i-lucide-image" class="size-8 text-muted" /></span>
        </div>
        <span v-if="item.cover" class="absolute left-3 top-3 rounded-full bg-default px-3 py-1.5 text-xs font-medium text-highlighted" data-testid="stay-cover-photo">{{ $t('cms.cover_photo') }}</span>
      </template>
      <template v-if="allPhotos" #tile-actions="{ item }">
        <UDropdownMenu :items="photoActions(item.id)" :content="{ align: 'end' }">
          <UButton icon="i-lucide-ellipsis" :aria-label="$t('cms.options_for_value_1', { value_1: item.title.toLowerCase() })" color="neutral" variant="solid" square class="absolute right-3 top-3 rounded-full shadow-sm" :disabled="p.saving.value" />
        </UDropdownMenu>
      </template>
      <template #bulk-actions="{ ids }">
        <UButton icon="i-lucide-folder-input" :aria-label="$t('cms.move_selected_photos')" color="neutral" variant="ghost" square :disabled="p.saving.value || changed" @click="openMove(ids)" />
      </template>
    </DashboardGridEditor>
    <template v-if="room">
      <EditorNavigationList :groups="roomDetails" :active-item="level.child.value" class="mt-8" />
      <UButton :label="$t('cms.delete_room_or_space_be11f7')" color="neutral" variant="link" :disabled="p.saving.value" class="mt-8 px-0 underline" @click="confirmDelete = true" />
    </template>
    <template v-if="changed" #footer>
      <DashboardPanelFooter :loading="p.saving.value" :disabled="p.saving.value || Boolean(p.loadError.value)" @cancel="cancelOrder" @save="saveOrder" />
    </template>
  </DashboardIndexPanel>
  <StayPhotoRoomDialog v-model:open="moving" :photos="moveDraft" @moved="selecting = false" />
  <DashboardListItemDialog v-model:open="adding" :title="$t('cms.add_photos_to_value_1', { value_1: title })" :save-label="$t('cms.add_photos')" :save-disabled="!addSelected.length || p.saving.value" :saving="p.saving.value" :error="p.photoError.value" @save="addExisting">
    <div class="grid grid-cols-2 gap-4 sm:grid-cols-3">
      <button v-for="photo in addCandidates" :key="photo.photo_id" type="button" :aria-label="$t('cms.select_photo_value_1', { value_1: savedOrder.indexOf(photo.photo_id) + 1 })" :aria-pressed="addSelected.includes(photo.photo_id)" :disabled="p.saving.value" class="relative aspect-square overflow-hidden rounded-xl border-2" :class="addSelected.includes(photo.photo_id) ? 'border-highlighted' : 'border-transparent'" @click="toggleAdd(photo.photo_id)">
        <img v-if="photo.url" :src="photo.url" alt="" class="size-full object-cover">
        <span class="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-default"><UIcon v-if="addSelected.includes(photo.photo_id)" name="i-lucide-check" class="size-4" /></span>
        <span v-if="photo.room_name" class="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1 text-sm text-white">{{ photo.room_name }}</span>
      </button>
    </div>
    <MediaPicker :organization-id="p.organizationId" accept="image" :title="$t('cms.add_photos')" :disabled="p.saving.value" @change="addRoomPhoto">
      <span class="inline-flex h-10 items-center gap-2 rounded-full bg-elevated px-4 font-medium text-highlighted"><i18n-t keypath="cms.content_1_add_from_media_library" scope="global"><template #content_1><UIcon name="i-lucide-image-plus" class="size-4" /></template></i18n-t></span>
    </MediaPicker>
    <template #actions><UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" :disabled="p.saving.value" @click="adding = false" /></template>
  </DashboardListItemDialog>
  <DashboardListItemDialog v-model:open="confirmDelete" :title="$t('cms.delete_room_or_space')" :show-actions="false" :saving="p.saving.value" :error="p.photoError.value">
    <p>{{ $t('cms.delete_value_1_its_photos_will_move_to_additional_photos_and_stay', { value_1: title }) }}</p>
    <div class="flex justify-between gap-4">
      <UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" :disabled="p.saving.value" @click="confirmDelete = false" />
      <UButton :label="$t('cms.delete_room_or_space_be11f7')" color="error" :loading="p.saving.value" @click="deleteRoom" />
    </div>
  </DashboardListItemDialog>
</template>

<script setup lang="ts">
import DashboardGridEditor from '~/components/dashboard/DashboardGridEditor.vue'
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import StayPhotoRoomDialog from '~/components/dashboard/StayPhotoRoomDialog.vue'
import MediaPicker from '~/lib/components/workspace/media/MediaPicker.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { stayPhotoRoomName, stayPhotoRoomTypes } from '~/shared/stay-photos'
import { stayRoomAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { stayAmenities } from '~/shared/stay-listing'
import { isNavigationFailure } from 'vue-router'
import { getErrorMessage } from '~/utils/errors'
const { locale: registryLocale } = useI18n()


const props = defineProps<{ roomId?: string | null }>()
const p = inject(productEditorKey)!
const { t } = useI18n()
const level = useRouteLevel()
const allPhotos = computed(() => props.roomId === undefined)
const room = computed(() => p.photoRooms.value.find(entry => entry.id === props.roomId) ?? null)
const title = computed(() => allPhotos.value ? t('cms.all_photos') : props.roomId === null ? t('cms.additional_photos') : room.value ? stayPhotoRoomName(room.value, p.photoRooms.value, stayPhotoRoomTypes(registryLocale.value)[room.value.type].label) : t('cms.room_or_space'))
const orderDraft = ref<string[] | null>(null)
const selecting = ref(false)
const selectedIds = ref<string[]>([])
const moving = ref(false)
const movePhotoIds = ref<string[]>([])
const moveDraft = computed(() => movePhotoIds.value.map(photo_id => ({ photo_id, expected_room_id: p.photoRooms.value.find(room => room.photo_ids.includes(photo_id))?.id ?? null })))
const adding = ref(false)
const addSelected = ref<string[]>([])
const addCandidates = computed(() => p.photoAssets.value.filter(photo => !room.value?.photo_ids.includes(photo.asset_id)).map((photo) => {
  const owner = p.photoRooms.value.find(entry => entry.photo_ids.includes(photo.asset_id))
  return { photo_id: photo.asset_id, expected_room_id: owner?.id ?? null, room_name: owner ? stayPhotoRoomName(owner, p.photoRooms.value, stayPhotoRoomTypes(registryLocale.value)[owner.type].label) : null, url: mediaStillUrl(photo) }
}))
watch([addCandidates, () => p.saving.value], ([candidates, saving]) => {
  if (saving || !adding.value || !addSelected.value.length) return
  const selected = addSelected.value
  const candidateIds = new Set(candidates.map(photo => photo.photo_id))
  if (selected.some(id => !candidateIds.has(id) && !room.value?.photo_ids.includes(id))) p.photoError.value = t('cms.a_selected_photo_is_no_longer_on_this_listing_review_the_remaining')
  addSelected.value = selected.filter(id => candidateIds.has(id))
  if (!addSelected.value.length) adding.value = false
})
const confirmDelete = ref(false)
const deleting = ref(false)
const savedOrder = computed(() => p.photoAssets.value.map(photo => photo.asset_id))
const changed = computed(() => orderDraft.value !== null && JSON.stringify(orderDraft.value) !== JSON.stringify(savedOrder.value))
const roomDetails = computed<EditorNavigationGroup[]>(() => {
  const current = room.value
  if (!current) return []
  return [{ id: 'room-details', items: [
    {
      id: 'beds', get label() { return t('cms.sleeping_arrangements') },
      get summary() { return current.sleeping_arrangements === null ? t('cms.add_details') : current.sleeping_arrangements.length ? current.sleeping_arrangements.map(bed => t(`stay.bed_types.${bed.type}`, { count: bed.count }, bed.count)).join(', ') : t('cms.no_beds_in_this_room') },
      placeholder: current.sleeping_arrangements === null,
      to: `${level.path.value}/beds`,
    },
    ...(current.type === 'bedroom' ? [{
      id: 'privacy', get label() { return t('cms.privacy_info') },
      get summary() { return current.private_attached_bathroom === null ? t('cms.add_details') : current.private_attached_bathroom ? t('cms.private_attached_bathroom') : t('cms.no_private_attached_bathroom') },
      placeholder: current.private_attached_bathroom === null,
      to: `${level.path.value}/privacy`,
    }] : []),
    {
      id: 'amenities', get label() { return t('cms.amenities') },
      get summary() { return current.amenities.length ? current.amenities.map(code => stayAmenities(registryLocale.value)[code].label).join(', ') : t('cms.add_amenities') },
      placeholder: current.amenities.length === 0,
      to: `${level.path.value}/amenities`,
    },
    ...(current.type === 'bedroom' ? [{
      id: 'accessibility', get label() { return t('cms.accessibility_features') },
      get summary() { return current.accessibility.some(feature => feature.available === true)
        ? current.accessibility.filter(feature => feature.available === true).map(feature => stayRoomAccessibilityDefinitions(registryLocale.value)[feature.feature].label).join(', ')
        : current.accessibility.some(feature => feature.available === false) ? t('cms.value_1_of_value_2_details_provided', { value_1: current.accessibility.filter(feature => feature.available !== null).length, value_2: current.accessibility.length }) : t('cms.add_details') },
      placeholder: current.accessibility.every(feature => feature.available === null),
      to: `${level.path.value}/accessibility`,
    }] : []),
  ] }]
})
const items = computed(() => {
  if (props.roomId && !room.value) return []
  const order = orderDraft.value ?? savedOrder.value
  // A failed write can reveal a concurrent upload. Keep that real photo
  // visible, while retaining the submitted order until Save or Cancel.
  const ids = [...order.filter(id => savedOrder.value.includes(id)), ...savedOrder.value.filter(id => !order.includes(id))]
  const assigned = new Set(p.photoRooms.value.flatMap(entry => entry.photo_ids))
  return ids.filter(id => allPhotos.value || (room.value ? room.value.photo_ids.includes(id) : !assigned.has(id))).map(id => ({
    id,
    get title() { return t('cms.photo_value_1', { value_1: ids.indexOf(id) + 1 }) },
    to: p.sectionPath(`photo/photos/${encodeURIComponent(id)}`),
    photo: p.photoAssets.value.find(photo => photo.asset_id === id)!,
    cover: changed.value ? ids[0] === id : p.product.value?.image?.asset_id === id,
  }))
})

function movePhoto(id: string, direction: -1 | 1) {
  if (p.saving.value) return
  const order = [...(orderDraft.value ?? savedOrder.value)]
  const from = order.indexOf(id)
  const to = from + direction
  if (from < 0 || to < 0 || to >= order.length) return
  order.splice(from, 1)
  order.splice(to, 0, id)
  orderDraft.value = order
}

function photoActions(id: string) {
  const index = items.value.findIndex(item => item.id === id)
  return [
    { get label() { return t('cms.move_backward') }, icon: 'i-lucide-arrow-left', disabled: index === 0, onSelect: () => movePhoto(id, -1) },
    { get label() { return t('cms.move_forward') }, icon: 'i-lucide-arrow-right', disabled: index === items.value.length - 1, onSelect: () => movePhoto(id, 1) },
  ]
}

function cancelOrder() {
  orderDraft.value = null
  p.photoError.value = null
}

async function saveOrder() {
  if (orderDraft.value && await p.reorderStayPhotos([...orderDraft.value])) orderDraft.value = null
}

async function addPhoto(asset: { asset_id: string } | null) {
  if (asset) await p.addStayPhoto(asset.asset_id)
}

async function removePhotos(ids: string[]) {
  if (await p.removeStayPhotos(ids)) {
    selecting.value = false
    orderDraft.value = null
  }
}

function openMove(ids: string[]) {
  movePhotoIds.value = ids
  moving.value = true
}

function openAdd() {
  addSelected.value = []
  p.photoError.value = null
  adding.value = true
}

function toggleAdd(id: string) {
  addSelected.value = addSelected.value.includes(id) ? addSelected.value.filter(entry => entry !== id) : [...addSelected.value, id]
}

async function addExisting() {
  if (!room.value) return
  const photos = addCandidates.value.filter(photo => addSelected.value.includes(photo.photo_id)).map(({ photo_id, expected_room_id }) => ({ photo_id, expected_room_id }))
  if (await p.moveStayPhotos(photos, { room_id: room.value.id })) adding.value = false
}

async function addRoomPhoto(asset: { asset_id: string } | null) {
  if (!asset || !room.value) return
  const roomId = room.value.id
  if (p.photoAssets.value.some(photo => photo.asset_id === asset.asset_id)) {
    const owner = p.photoRooms.value.find(entry => entry.photo_ids.includes(asset.asset_id))
    if (await p.moveStayPhotos([{ photo_id: asset.asset_id, expected_room_id: owner?.id ?? null }], { room_id: roomId })) adding.value = false
  } else if (await p.addStayPhoto(asset.asset_id, roomId)) adding.value = false
}

async function deleteRoom() {
  if (!room.value) return
  deleting.value = true
  try {
    if (!await p.deleteStayPhotoRoom(room.value.id)) return
    confirmDelete.value = false
    const result = await navigateTo(level.to.value!)
    if (isNavigationFailure(result)) throw result
  } catch (error) {
    p.photoError.value = getErrorMessage(error, t('cms.the_room_was_deleted_but_the_photo_tour_could_not_be_opened'))
  } finally {
    deleting.value = false
  }
}

watchEffect(() => {
  if (props.roomId && p.product.value && !p.loadError.value && !p.saving.value && !deleting.value && !p.photoError.value && !room.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.room_or_space_not_found') } }))
})

onBeforeRouteLeave(() => {
  if (p.saving.value) return false
  orderDraft.value = null
})
onBeforeRouteUpdate((to, from) => {
  if (!p.saving.value && to.path !== from.path) orderDraft.value = null
})
</script>
