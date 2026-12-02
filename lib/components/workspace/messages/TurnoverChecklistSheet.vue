<template>
  <!-- Done on a turnover with a checklist: each item, its reference photo, a yes/no or a number, and a photo where required. -->
  <DashboardListItemDialog v-model:open="open" :title="$t('cms.turnover_checklist')" :saving="submitting" :save-label="$t('cms.done')" :error="error" data-testid="turnover-checklist-sheet" @save="submit">
    <p class="mb-4 text-sm text-muted">{{ checklist.arrival_label }}</p>
    <ul class="divide-y divide-default">
      <li v-for="item in checklist.items" :key="item.id" class="py-5" :data-checklist-item="item.id">
        <div class="flex items-start gap-3">
          <button v-if="item.reference_photo" type="button" class="shrink-0" :aria-label="$t('cms.how_value_1_should_look', { value_1: item.title })" @click="viewer = { photos: [{ url: item.reference_photo.url }], at: 0 }">
            <img :src="item.reference_photo.thumbnail_url" alt="" class="size-16 rounded-lg object-cover">
          </button>
          <div class="min-w-0 flex-1">
            <p class="text-base font-medium text-highlighted">{{ item.title }}</p>
            <p v-if="item.instructions" class="mt-1 whitespace-pre-line text-sm text-muted">{{ item.instructions }}</p>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-3">
          <template v-if="item.type === 'confirm'">
            <UButton :label="$t('cms.done')" color="neutral" :variant="answers[item.id]?.confirmed === true ? 'solid' : 'outline'" @click="answers[item.id] = { confirmed: true }" />
            <UButton :label="$t('cms.not_done')" color="neutral" :variant="answers[item.id]?.confirmed === false ? 'solid' : 'outline'" @click="answers[item.id] = { confirmed: false }" />
          </template>
          <template v-else>
            <UInputNumber :model-value="answers[item.id]?.counted ?? undefined" :min="0" :aria-label="$t('cms.value_1_counted', { value_1: item.title })" class="w-36" @update:model-value="value => answers[item.id] = { counted: value ?? undefined }" />
            <span class="text-sm text-muted">{{ $t('cms.of_value_1_required', { value_1: item.required }) }}</span>
            <span v-if="shortage(item) > 0" class="text-sm font-medium text-error">{{ $t('cms.short_by_value_1', { value_1: shortage(item) }) }}</span>
          </template>
          <span class="ms-auto flex items-center gap-2">
            <img v-if="previews[item.id]" :src="previews[item.id]" alt="" class="size-12 rounded-lg object-cover">
            <UButton :label="photos[item.id] ? $t('cms.replace_photo') : item.photo_required ? $t('cms.add_photo') : $t('cms.photo')" icon="i-lucide-camera" color="neutral" :variant="item.photo_required && !photos[item.id] ? 'solid' : 'ghost'" size="sm" @click="pick(item.id)" />
          </span>
        </div>
      </li>
    </ul>
    <UFormField :label="$t('cms.note')" :hint="$t('cms.optional')" class="mt-4">
      <UTextarea v-model="note" variant="none" :rows="2" :placeholder="$t('cms.anything_the_host_should_know')" class="w-full" />
    </UFormField>
    <UButton v-if="checklist.close_without" :label="$t('cms.close_without_the_checklist')" color="neutral" variant="link" class="mt-4 px-0" :disabled="submitting" data-testid="turnover-checklist-close-without" @click="closeWithout" />
    <input ref="fileInput" type="file" accept="image/*" capture="environment" class="hidden" @change="chosen">
    <MessagePhotoViewer v-model="viewer" />
  </DashboardListItemDialog>
</template>

<script setup lang="ts">
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import MessagePhotoViewer, { type MessagePhotoViewerState } from './MessagePhotoViewer.vue'
import type { TaskChecklist } from '~/shared/turnover-checklist'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


const props = defineProps<{ checklist: TaskChecklist; path: string }>()
const emit = defineEmits<{ done: [] }>()
const open = defineModel<boolean>('open', { default: false })

const answers = reactive<Record<string, { confirmed?: boolean; counted?: number }>>({})
const photos = reactive<Record<string, File>>({})
const previews = reactive<Record<string, string>>({})
const note = ref('')
const viewer = ref<MessagePhotoViewerState | null>(null)
const submitting = ref(false)
const error = ref<string | null>(null)

const shortage = (item: TaskChecklist['items'][number]) => {
  const counted = answers[item.id]?.counted
  return counted === undefined || item.required === null ? 0 : Math.max(0, item.required - counted)
}

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
let picking: string | null = null
function pick(id: string) {
  picking = id
  fileInput.value?.click()
}

/** A phone photo, made small enough to send: at most 1600px on its long side, as JPEG. */
async function shrink(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  if (!blob) throw new Error(t('cms.value_1_could_not_be_read_as_a_photo', { value_1: file.name }))
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' })
}

async function chosen(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !picking) return
  const id = picking
  error.value = null
  try {
    photos[id] = await shrink(file)
    if (previews[id]) URL.revokeObjectURL(previews[id])
    previews[id] = URL.createObjectURL(photos[id])
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_photo_could_not_be_read'))
  }
}
onBeforeUnmount(() => Object.values(previews).forEach(url => URL.revokeObjectURL(url)))

async function closeWithout() {
  if (submitting.value) return
  submitting.value = true
  error.value = null
  try {
    await applicationFetch(props.path, { method: 'POST', body: note.value.trim() ? { note: note.value.trim() } : {}, validate: (value: unknown): value is { task: { status: string } } => isRecord(value) && isRecord(value.task) && value.task.status === 'done' })
    open.value = false
    emit('done')
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.done_could_not_be_saved'))
  } finally {
    submitting.value = false
  }
}

// The server checks every answer and photo and names what is missing; the sheet sends what was entered.
async function submit() {
  if (submitting.value) return
  submitting.value = true
  error.value = null
  try {
    const form = new FormData()
    form.append('checklist', JSON.stringify({ items: props.checklist.items.filter(item => answers[item.id] && Object.values(answers[item.id]!).some(value => value !== undefined)).map(item => ({ id: item.id, ...answers[item.id] })) }))
    for (const [id, file] of Object.entries(photos)) form.append(`photo:${id}`, file)
    if (note.value.trim()) form.append('note', note.value.trim())
    await applicationFetch(props.path, { method: 'POST', body: form, validate: (value: unknown): value is { task: { status: string } } => isRecord(value) && isRecord(value.task) && value.task.status === 'done' })
    open.value = false
    emit('done')
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.done_could_not_be_saved'))
  } finally {
    submitting.value = false
  }
}
</script>
