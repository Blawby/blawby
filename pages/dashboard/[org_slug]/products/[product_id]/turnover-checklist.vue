<template>
  <DashboardLeafPanel
    id="product-turnover-checklist"
    :title="$t('cms.turnover_checklist')"
    :lead="$t('cms.what_a_clean_must_leave_done_asks_the_cleaner_for_each_item')"
    desktop-cancel
    :saving="saving"
    :disabled="!manage || !changed || saving"
    :error="error ?? ''"
    @cancel="revert"
    @save="save"
  >
    <template v-if="draft">
      <ul v-if="draft.length" class="divide-y divide-default">
        <li v-for="(item, index) in draft" :key="item.key" class="flex items-start gap-4 py-5" data-testid="turnover-checklist-item">
          <img v-if="item.reference_photo" :src="item.reference_photo.thumbnail_url" alt="" class="size-14 shrink-0 rounded-lg object-cover">
          <span v-else class="flex size-14 shrink-0 items-center justify-center rounded-lg bg-elevated"><UIcon :name="item.type === 'count' ? 'i-lucide-hash' : 'i-lucide-check'" class="size-6 text-muted" /></span>
          <button type="button" class="min-w-0 flex-1 text-left" :disabled="!manage || saving" @click="openItem(index)">
            <p class="text-base font-medium text-highlighted">{{ item.title }}</p>
            <p class="mt-1 text-sm text-muted">{{ itemSummary(item) }}</p>
          </button>
          <div v-if="manage" class="flex shrink-0 gap-1">
            <UButton icon="i-lucide-arrow-up" color="neutral" variant="ghost" square size="sm" :disabled="index === 0 || saving" :aria-label="$t('cms.move_value_1_up', { value_1: item.title })" @click="move(index, -1)" />
            <UButton icon="i-lucide-arrow-down" color="neutral" variant="ghost" square size="sm" :disabled="index === draft.length - 1 || saving" :aria-label="$t('cms.move_value_1_down', { value_1: item.title })" @click="move(index, 1)" />
          </div>
        </li>
      </ul>
      <DashboardEmptyState v-else illustration="/images/empty-states/tasks.webp" :title="$t('cms.no_checklist_yet_done_stays_one_tap_until_you_add_an_item')" />
      <div v-if="manage" class="mt-6 flex flex-col gap-3">
        <UButton :label="$t('cms.add_item')" icon="i-lucide-plus" color="neutral" variant="outline" class="w-full justify-center rounded-xl py-4" :disabled="saving || draft.length >= CHECKLIST_LIMITS.items" data-testid="turnover-checklist-add" @click="openItem(null)" />
        <UButton v-if="saved?.items.length && otherHomes.length" :label="$t('cms.copy_to_other_homes')" icon="i-lucide-copy" color="neutral" variant="ghost" class="w-full justify-center" :disabled="saving || changed" @click="copyOpen = true" />
      </div>
    </template>

    <DashboardListItemDialog v-model:open="itemOpen" :title="editing === null ? $t('cms.add_item') : $t('cms.edit_item')" :removable="editing !== null" :save-disabled="!itemValid || uploading" :error="itemError" :save-label="$t('cms.done')" @save="commitItem" @remove="removeItem">
      <div v-if="item" class="flex flex-col gap-5">
        <UFormField :label="$t('cms.item')" required>
          <UInput v-model="item.title" :maxlength="CHECKLIST_LIMITS.title" :placeholder="$t('cms.bath_towels')" class="w-full" autofocus />
        </UFormField>
        <UFormField :label="$t('cms.instructions')" :hint="$t('cms.optional')">
          <UTextarea :model-value="item.instructions ?? ''" variant="none" :maxlength="CHECKLIST_LIMITS.instructions" :placeholder="$t('cms.folded_on_the_bed_one_set_per_guest')" :rows="2" class="w-full" @update:model-value="value => item!.instructions = value ? String(value) : null" />
        </UFormField>
        <URadioGroup v-model="item.type" variant="card" :items="[{ value: 'confirm', label: $t('cms.done_or_not') }, { value: 'count', label: $t('cms.a_number_to_count') }]" />
        <template v-if="item.type === 'count'">
          <SettingRow v-model="item.per_guest" :label="$t('cms.per_arriving_guest')" :description="$t('cms.counted_against_the_guests_arriving_next')" />
          <UFormField :label="item.per_guest ? $t('cms.per_guest') : $t('cms.at_least')">
            <UInputNumber v-model="item.minimum" :min="0" :max="CHECKLIST_LIMITS.count" class="w-full" />
          </UFormField>
          <UFormField v-if="item.per_guest" :label="$t('cms.when_no_arrival_is_booked')">
            <UInputNumber v-model="item.baseline" :min="0" :max="CHECKLIST_LIMITS.count" class="w-full" />
          </UFormField>
        </template>
        <SettingRow v-model="item.photo_required" :label="$t('cms.photo_required')" :description="$t('cms.done_waits_for_a_photo_of_this_item')" />
        <div>
          <p class="text-base font-medium text-highlighted">{{ $t('cms.reference_photo') }}</p>
          <p class="mt-1 text-sm text-muted">{{ $t('cms.how_it_should_look_only_your_team_sees_it') }}</p>
          <div class="mt-3 flex items-center gap-3">
            <img v-if="item.reference_photo" :src="item.reference_photo.thumbnail_url" alt="" class="size-20 rounded-lg object-cover">
            <UButton :label="item.reference_photo ? $t('cms.replace') : $t('cms.add_photo')" icon="i-lucide-image-plus" color="neutral" variant="outline" :loading="uploading" @click="pickReference" />
            <UButton v-if="item.reference_photo" :label="$t('cms.remove')" color="neutral" variant="ghost" @click="item.reference_photo = null" />
            <input ref="referenceInput" type="file" accept="image/*" class="hidden" @change="uploadReference">
          </div>
        </div>
      </div>
    </DashboardListItemDialog>

    <DashboardListItemDialog v-model:open="copyOpen" :title="$t('cms.copy_checklist')" :saving="copying" :save-disabled="!copyTargets.length" :save-label="$t('cms.copy')" :error="copyError" @save="copy">
      <p class="mb-4 text-sm text-muted">{{ $t('cms.each_home_you_choose_gets_this_checklist_in_place_of_its_own') }}</p>
      <UCheckboxGroup v-model="copyTargets" :items="otherHomes" />
    </DashboardListItemDialog>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { CHECKLIST_LIMITS, isHomeTurnoverChecklist, type ChecklistPhoto, type HomeTurnoverChecklist } from '~/shared/turnover-checklist'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const toast = useToast()
const dashboardApi = useDashboardApi()
const productId = computed(() => String(route.params.product_id))
const org = computed(() => String(route.params.org_slug))
const url = computed(() => `/api/dashboard/stay-homes/${encodeURIComponent(productId.value)}/turnover-checklist`)
const isRead = (value: unknown): value is { checklist: HomeTurnoverChecklist } => isRecord(value) && isHomeTurnoverChecklist(value.checklist)
const { data, error: readError } = await useAsyncData(`turnover-checklist:${org.value}:${productId.value}`, () => dashboardApi(url.value, { validate: isRead }))
const isHomes = (value: unknown): value is { homes: Array<{ product_id: string; internal_name: string }>; manage: boolean } =>
  isRecord(value) && Array.isArray(value.homes) && value.homes.every(home => isRecord(home) && typeof home.product_id === 'string' && typeof home.internal_name === 'string')
const { data: homes } = await useAsyncData(`turnover-checklist-homes:${org.value}`, () => dashboardApi('/api/dashboard/stay-homes', { query: { view: 'calendar' }, validate: isHomes }))

const manage = computed(() => p.arrivalManage.value)
const saved = computed(() => data.value?.checklist ?? null)
const otherHomes = computed(() => (homes.value?.homes ?? []).filter(home => home.product_id !== productId.value).map(home => ({ value: home.product_id, label: home.internal_name })))

type DraftItem = Omit<HomeTurnoverChecklist['items'][number], 'id'> & { id?: string; key: string }
const draft = ref<DraftItem[] | null>(null)
function revert() {
  draft.value = saved.value ? saved.value.items.map(item => ({ ...item, key: item.id })) : null
}
watch(saved, revert, { immediate: true })
const toWrite = (items: DraftItem[]) => items.map(({ key: _key, reference_photo, ...item }) => ({ ...item, instructions: item.instructions?.trim() || null, reference_photo_id: reference_photo?.id ?? null }))
const changed = computed(() => Boolean(saved.value && draft.value && JSON.stringify(toWrite(draft.value)) !== JSON.stringify(toWrite(saved.value.items.map(item => ({ ...item, key: item.id }))))))

function itemSummary(item: DraftItem): string {
  const count = item.type === 'confirm' ? 'Done or not'
    : item.per_guest ? `${item.minimum} per arriving guest · ${item.baseline} with no same-day arrival` : `At least ${item.minimum}`
  return [count, item.photo_required ? 'Photo required' : null].filter(Boolean).join(' · ')
}

const saving = ref(false)
const error = ref<string | null>(readError.value ? getErrorMessage(readError.value, t('cms.the_checklist_could_not_be_loaded')) : null)
async function save() {
  if (!draft.value || saving.value) return
  saving.value = true
  error.value = null
  try {
    data.value = await dashboardApi(url.value, { method: 'PUT', body: { items: toWrite(draft.value), expected_revision: saved.value!.revision }, validate: isRead })
    await p.refreshArrival()
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.the_checklist_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}

function move(index: number, by: number) {
  if (!draft.value) return
  const items = [...draft.value]
  const [moved] = items.splice(index, 1)
  items.splice(index + by, 0, moved!)
  draft.value = items
}

// One item at a time in a sheet; it joins the draft, which Save commits whole.
const itemOpen = ref(false)
const editing = ref<number | null>(null)
const item = ref<DraftItem | null>(null)
const itemError = ref<string | null>(null)
function openItem(index: number | null) {
  editing.value = index
  item.value = index === null
    ? { key: crypto.randomUUID(), title: '', instructions: null, type: 'confirm', minimum: null, per_guest: false, baseline: null, photo_required: false, reference_photo: null }
    : { ...draft.value![index]! }
  itemError.value = null
  itemOpen.value = true
}
const itemValid = computed(() => {
  const value = item.value
  if (!value?.title.trim()) return false
  if (value.type === 'confirm') return true
  return value.minimum !== null && (!value.per_guest || value.baseline !== null)
})
function commitItem() {
  if (!item.value || !draft.value || !itemValid.value) return
  const value = item.value
  const next: DraftItem = { ...value, title: value.title.trim(), minimum: value.type === 'count' ? value.minimum : null, per_guest: value.type === 'count' && value.per_guest, baseline: value.type === 'count' && value.per_guest ? value.baseline : null }
  draft.value = editing.value === null ? [...draft.value, next] : draft.value.map((existing, index) => index === editing.value ? next : existing)
  itemOpen.value = false
}
function removeItem() {
  if (editing.value === null || !draft.value) return
  draft.value = draft.value.filter((_, index) => index !== editing.value)
  itemOpen.value = false
}

const referenceInput = useTemplateRef<HTMLInputElement>('referenceInput')
const { upload, uploading } = useMediaUpload(`/api/editor/organizations/${p.organizationId}`)
const pickReference = () => referenceInput.value?.click()
async function uploadReference(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !item.value) return
  itemError.value = null
  try {
    const uploaded = await upload(file, { checklistProductId: productId.value })
    if (!uploaded) throw new Error(t('cms.only_an_image_can_be_a_reference_photo'))
    const photo: ChecklistPhoto = { id: uploaded.asset_id, url: uploaded.url, thumbnail_url: uploaded.thumbnail_url ?? uploaded.url }
    item.value.reference_photo = photo
  } catch (cause) {
    itemError.value = getErrorMessage(cause, t('cms.the_photo_could_not_be_uploaded'))
  }
}

const copyOpen = ref(false)
const copyTargets = ref<string[]>([])
const copying = ref(false)
const copyError = ref<string | null>(null)
async function copy() {
  copying.value = true
  copyError.value = null
  try {
    const result = await dashboardApi(`${url.value}/copy`, { method: 'POST', body: { product_ids: copyTargets.value },
      validate: (value: unknown): value is { product_ids: string[] } => isRecord(value) && Array.isArray(value.product_ids) })
    toast.add({ get title() { return t('cms.copied_to_value_1_value_2', { value_1: result.product_ids.length, value_2: result.product_ids.length === 1 ? t('cms.home_4ea140') : t('cms.homes_cd6688') }) }, color: 'success' })
    copyOpen.value = false
    copyTargets.value = []
  } catch (cause) {
    copyError.value = getErrorMessage(cause, t('cms.the_checklist_could_not_be_copied'))
  } finally {
    copying.value = false
  }
}
onBeforeRouteLeave(() => revert())
</script>
