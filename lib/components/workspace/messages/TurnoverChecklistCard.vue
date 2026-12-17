<template>
  <div class="w-full max-w-md rounded-3xl bg-default p-4 shadow-sm ring-1 ring-default" data-testid="turnover-checklist-card">
    <p class="text-base font-semibold text-highlighted">{{ $t('cms.checklist_submitted') }}</p>
    <p class="mt-1 text-sm text-muted">
      {{ checklist.summary }}<template v-if="photoCount"> · {{ $t('cms.checklist_photo_count', { count: photoCount }) }}</template>
    </p>
    <p v-if="firstFlagged" class="mt-2 text-sm text-highlighted">
      {{ firstFlagged.title }} <span class="text-error">· {{ result(firstFlagged) }}</span>
    </p>
    <UButton :label="$t('cms.view_checklist')" trailing-icon="i-lucide-chevron-right" color="neutral" variant="ghost" class="mt-2 -ms-2" @click="open = true" />
    <DashboardListItemDialog v-model:open="open" :title="$t('cms.turnover_checklist')" :show-actions="Boolean(assignee)" :save-label="$t('cms.message_value_1', { value_1: assignee })" :close-auto-focus="restoreFocus" @save="messageAssignee">
      <p class="text-sm text-muted">{{ checklist.arrival_label }}</p>
      <ul class="mt-3 divide-y divide-default">
        <li v-for="item in checklist.items" :key="item.id" class="py-3" :data-checklist-item="item.id" :data-flagged="item.flagged || undefined">
          <div class="flex items-start justify-between gap-3">
            <p class="text-sm font-medium text-highlighted">{{ item.title }}</p>
            <p class="shrink-0 text-sm" :class="item.flagged ? 'font-medium text-error' : 'text-muted'">{{ result(item) }}</p>
          </div>
          <div v-if="item.photo || item.reference_photo" class="mt-2 grid grid-cols-2 gap-2">
            <figure>
              <button v-if="item.photo" type="button" class="block w-full overflow-hidden rounded-xl bg-accented" :aria-label="$t('cms.open_the_photo_of_value_1', { value_1: item.title })" @click="emit('view', [item.photo, item.reference_photo].filter(isPhoto), 0)">
                <img :src="item.photo.thumbnail_url" alt="" loading="lazy" class="aspect-square w-full object-cover">
              </button>
              <div v-else class="flex aspect-square items-center justify-center rounded-xl bg-elevated text-xs text-muted">{{ $t('cms.no_photo_a13be0') }}</div>
              <figcaption class="mt-1 text-xs text-muted">{{ item.photo ? $t('cms.taken_value_1', { value_1: taken }) : '' }}</figcaption>
            </figure>
            <figure v-if="item.reference_photo">
              <button type="button" class="block w-full overflow-hidden rounded-xl bg-accented" :aria-label="$t('cms.how_value_1_should_look', { value_1: item.title })" @click="emit('view', [item.photo, item.reference_photo].filter(isPhoto), item.photo ? 1 : 0)">
                <img :src="item.reference_photo.thumbnail_url" alt="" loading="lazy" class="aspect-square w-full object-cover">
              </button>
              <figcaption class="mt-1 text-xs text-muted">{{ $t('cms.reference') }}</figcaption>
            </figure>
          </div>
        </li>
      </ul>
      <p v-if="checklist.note" class="mt-2 whitespace-pre-wrap break-words text-sm text-highlighted">{{ checklist.note }}</p>
    </DashboardListItemDialog>
  </div>
</template>

<script setup lang="ts">
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import type { ChecklistPhoto, ChecklistSubmissionView } from '~/shared/turnover-checklist'

const props = defineProps<{ checklist: ChecklistSubmissionView; sentAt: string; assignee?: string }>()
const emit = defineEmits<{ view: [photos: ChecklistPhoto[], at: number]; message: [name: string] }>()
const { t } = useI18n()
const open = ref(false)
let recipient = ''
function messageAssignee() {
  if (!props.assignee) return
  recipient = props.assignee
  open.value = false
}
function restoreFocus(event: Event) {
  if (!recipient) return
  event.preventDefault()
  emit('message', recipient)
  recipient = ''
}
const isPhoto = (photo: ChecklistPhoto | null): photo is ChecklistPhoto => photo !== null
const firstFlagged = computed(() => props.checklist.items.find(item => item.flagged))
const photoCount = computed(() => props.checklist.items.filter(item => item.photo).length)
// The photos arrive with Done: when they were taken is when it was submitted.
const taken = computed(() => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(props.sentAt)))
function result(item: ChecklistSubmissionView['items'][number]): string {
  if (item.type === 'confirm') return t(item.confirmed ? 'cms.done' : 'cms.not_done')
  const count = t('cms.value_1_of_value_2', { value_1: item.counted, value_2: item.required })
  return item.shortage ? `${count} · ${t('cms.short_by_value_1', { value_1: item.shortage })}` : count
}
</script>
