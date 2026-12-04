<template>
  <DashboardListItemDialog v-model:open="open" :title="moving ? $t('cms.move_photos') : $t('cms.choose_a_room_or_space')" :save-label="moving ? $t('cms.move') : $t('cms.add')" :saving="p.saving.value" :save-disabled="!choice || unchanged || p.saving.value || Boolean(p.loadError.value)" :error="p.photoError.value" @save="save">
    <template v-if="moving">
      <h2 class="text-xl font-medium text-highlighted">{{ $t('cms.choose_a_room_or_space') }}</h2>
      <URadioGroup v-model="choice" :items="destinations" variant="card" indicator="hidden" color="neutral" :disabled="p.saving.value" :aria-label="$t('cms.choose_a_room_or_space')" :ui="tileUi">
        <template #label="{ item }">
          <span class="flex aspect-square items-center justify-center overflow-hidden rounded-xl bg-elevated">
            <img v-if="item.url" :src="item.url" alt="" class="size-full object-cover">
            <img v-else :src="item.artwork" alt="" width="80" height="80" loading="lazy" decoding="async" class="size-20 max-w-[75%] object-contain">
          </span>
          <span class="mt-3 block font-medium">{{ item.label }}</span>
          <span class="mt-1 block text-sm font-normal text-muted">{{ item.count ? `${item.count} ${item.count === 1 ? $t('cms.photo_55c64d') : $t('cms.photos')}` : $t('cms.add_photos') }}</span>
        </template>
      </URadioGroup>
      <h2 class="pt-4 text-xl font-medium text-highlighted">{{ $t('cms.add_a_new_room_or_space') }}</h2>
    </template>
    <UInput v-model="search" icon="i-lucide-search" :placeholder="$t('cms.search_rooms_and_spaces')" :aria-label="$t('cms.search_rooms_and_spaces')" class="w-full" :disabled="p.saving.value" />
    <URadioGroup v-model="choice" :items="types" variant="card" indicator="hidden" color="neutral" :disabled="p.saving.value" :aria-label="moving ? $t('cms.add_a_new_room_or_space') : $t('cms.room_or_space_type')" :ui="tileUi">
      <template #label="{ item }">
        <span class="flex aspect-square items-center justify-center rounded-xl bg-elevated">
          <img :src="item.artwork" alt="" width="80" height="80" loading="lazy" decoding="async" class="size-20 max-w-[75%] object-contain">
        </span>
        <span class="mt-3 block font-medium"><span v-if="moving" class="sr-only">{{ $t('cms.add_new') }} </span>{{ item.label }}</span>
      </template>
    </URadioGroup>
    <div v-if="!types.length" role="status">
      <DashboardEmptyState illustration="/images/empty-states/search-empty.webp" :title="$t('cms.no_matching_rooms_or_spaces')" />
    </div>
    <template #actions><UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" :disabled="p.saving.value" @click="open = false" /></template>
  </DashboardListItemDialog>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import { stayPhotoRoomTypes, isStayPhotoRoomType, stayPhotoRoomName, type StayPhotoRoom } from '~/shared/stay-photos'
import { mediaStillUrl } from '~/shared/media-placement-contract'
const { t, locale: registryLocale } = useI18n()


const props = defineProps<{ photos?: Array<{ photo_id: string; expected_room_id: string | null }> }>()
const emit = defineEmits<{ created: [room: StayPhotoRoom]; moved: [] }>()
const open = defineModel<boolean>('open', { default: false })
const p = inject(productEditorKey)!
const choice = ref<string>()
const search = ref('')
const moving = computed(() => props.photos !== undefined)
const tileUi = { fieldset: 'grid grid-cols-2 gap-4 sm:grid-cols-3', item: 'block min-w-0 rounded-2xl p-2', wrapper: 'w-full', label: 'block w-full' }
const types = computed(() => Object.entries(stayPhotoRoomTypes(registryLocale.value))
  .filter(([, type]) => type.label.toLowerCase().includes(search.value.trim().toLowerCase()))
  .map(([key, type]) => ({ value: `type:${key}`, label: type.label, artwork: type.artwork })))
const destinations = computed(() => {
  const assigned = new Set(p.photoRooms.value.flatMap(room => room.photo_ids))
  const additional = p.photoAssets.value.filter(photo => !assigned.has(photo.asset_id))
  return [
    ...p.photoRooms.value.map(room => ({ value: `room:${room.id}`, label: stayPhotoRoomName(room, p.photoRooms.value, stayPhotoRoomTypes(registryLocale.value)[room.type].label), artwork: stayPhotoRoomTypes(registryLocale.value)[room.type].artwork, count: room.photo_ids.length, url: firstPhoto(room.photo_ids) })),
    { value: 'additional', label: t('cms.additional_photos'), artwork: '/images/empty-states/photos.webp', count: additional.length, url: mediaStillUrl(additional[0]) },
  ]
})
const unchanged = computed(() => moving.value && props.photos!.every(photo => photo.expected_room_id === (choice.value === 'additional' ? null : choice.value?.startsWith('room:') ? choice.value.slice(5) : undefined)))

function firstPhoto(ids: string[]) {
  const photo = p.photoAssets.value.find(entry => ids.includes(entry.asset_id))
  return photo ? mediaStillUrl(photo) : null
}

watch(open, (value) => {
  if (!value) return
  search.value = ''
  p.photoError.value = null
  const first = props.photos?.[0]?.expected_room_id
  choice.value = props.photos?.every(photo => photo.expected_room_id === first) ? (first ? `room:${first}` : 'additional') : undefined
})

async function save() {
  if (!choice.value || unchanged.value || p.saving.value) return
  if (choice.value.startsWith('type:')) {
    const type = choice.value.slice(5)
    if (!isStayPhotoRoomType(type)) return
    if (moving.value) {
      if (!await p.moveStayPhotos(props.photos!, { new_room_type: type })) return
      emit('moved')
    } else {
      const room = await p.createStayPhotoRoom(type)
      if (!room) return
      emit('created', room)
    }
  } else if (moving.value) {
    if (!await p.moveStayPhotos(props.photos!, { room_id: choice.value === 'additional' ? null : choice.value.slice(5) })) return
    emit('moved')
  } else return
  open.value = false
}
</script>
