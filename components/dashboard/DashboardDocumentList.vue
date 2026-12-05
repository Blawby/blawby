<template>
  <section class="space-y-(--document-gap)" :data-testid="`menu-scope-${group.id}`">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="font-semibold">{{ group.label }}</h2>
      <UButton v-for="row in extraLinks" :key="row.id" :to="row.to" :label="row.label" variant="link" color="neutral" />
    </div>
    <DashboardListEditor
      :items="items" :title="group.label" :editing="editing" v-model:selected="selected"
      :read-only="!add && !order && !remove && !move && !items.some(item => item.removable)"
      :edit-label="list.edit_label" :done-label="list.done_label" :empty-title="list.empty_title" :empty-illustration="list.empty_illustration"
      :reorderable="Boolean(order)" :selectable="Boolean(remove || move)" :addable="Boolean(add) && !editing"
      :add-label="add?.label" :add-to="add?.to" :disabled="busy" :removing-id="removingId"
      @update:editing="edit" @add="add?.action?.kind === 'catalog_list_edit' && open(add.action)" @remove="item => item.row.remove_action && deleteSection(item.row.remove_action, item.id)"
      @move="(item, direction) => reorder(item.id, direction)">
      <template #item="{ item }">
        <span class="flex items-center gap-(--document-gap)" :data-testid="(item.row.native === 'section' ? 'collection-' : 'product-') + item.id">
          <img v-if="item.row.image" :src="item.row.image" alt="" :width="imageSize" :height="imageSize" class="shrink-0 rounded-lg object-cover">
          <UIcon v-else name="i-lucide-image" class="size-6 shrink-0 text-muted" />
          <span class="min-w-0">
            <span class="block truncate font-semibold">{{ item.title }}</span>
            <span v-if="item.summary" class="block text-sm text-muted">{{ item.summary }}</span>
          </span>
        </span>
      </template>
      <template #selection-actions>
        <UButton v-if="move" :label="move.label" variant="soft" color="neutral" :disabled="busy" data-testid="product-move-open" @click="open(move)" />
        <UButton v-if="remove" :label="remove.label" variant="soft" color="neutral" :disabled="busy" data-testid="product-remove-from-section" @click="submit(remove)" />
      </template>
    </DashboardListEditor>
    <UAlert v-if="error && !active" color="error" variant="soft" :description="error" />
    <UButton v-if="error && !active && order?.labels.use_current" :label="order.labels.use_current" color="neutral" variant="soft"
      :disabled="busy" @click="resetAndRefresh" />
    <DashboardListItemDialog v-if="active" v-model:open="dialog" :title="active.title" :save-label="active.save_label"
      :saving="busy" :error="error" :save-disabled="active.mode === 'move' ? !targetId : !chosen.length" @save="submit(active)">
      <template v-if="active.mode === 'move'">
        <UFormField :label="active.labels.select_target">
          <URadioGroup v-if="active.targets?.length" v-model="targetId" :items="targets" variant="card" />
          <p v-else>{{ active.labels.empty }}</p>
        </UFormField>
      </template>
      <template v-else-if="active.mode === 'add'">
        <UButton v-if="active.create" :label="active.create.label" :to="active.create.to" color="neutral" variant="soft" block @click="dialog = false" />
        <UInput v-if="active.labels.search" v-model="search" :aria-label="active.labels.search" :placeholder="active.labels.search" class="w-full" />
        <UCheckboxGroup v-if="choices.length" v-model="chosen" :items="choices" />
        <p v-else>{{ active.labels.empty }}</p>
      </template>
      <UButton v-if="error && active.labels.use_current" :label="active.labels.use_current" color="neutral" variant="soft" :disabled="busy" @click="resetAndRefresh" />
    </DashboardListItemDialog>
  </section>
</template>

<script setup lang="ts">
import DashboardListEditor from './DashboardListEditor.vue'
import DashboardListItemDialog from './DashboardListItemDialog.vue'
import DashboardConfirmDialog from './DashboardConfirmDialog.vue'
import { writeCatalogListEdit } from '~/composables/catalogListWrite'
import type { CatalogListEdit, CatalogRow, CatalogScreenDocument, DeleteCatalogSection } from '~/shared/catalog-screen'

type Group = NonNullable<CatalogScreenDocument['groups']>[number]
const props = defineProps<{ group: Group; rows: CatalogRow[]; imageSize?: number }>()
const emit = defineEmits<{ saved: [] }>()
const confirm = useOverlay().create(DashboardConfirmDialog)
const list = computed(() => props.group.list!)
const find = (id?: string) => props.rows.find(row => row.id === id)
const action = (id?: string) => {
  const entry = find(id)?.action
  return entry?.kind === 'catalog_list_edit' ? entry : undefined
}
const add = computed(() => find(list.value.add_id))
const order = computed(() => action(list.value.order_id))
const move = computed(() => action(list.value.move_id))
const remove = computed(() => action(list.value.remove_id))
const extraLinks = computed(() => props.rows.filter(row => row.to && row.native === 'menu'))
const sourceRows = computed(() => props.rows.filter(row => row.to && !row.action && row.id !== list.value.add_id && row.native !== 'menu'))
const editing = ref(false)
const selected = ref<string[]>([])
const draft = ref<string[] | null>(null)
const draftExpected = ref<string[] | null>(null)
const busy = ref(false)
const removingId = ref<string | null>(null)
const error = ref('')
const active = ref<CatalogListEdit>()
const dialog = ref(false)
const targetId = ref('')
const chosen = ref<string[]>([])
const search = ref('')
const choices = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase()
  return (active.value?.choices ?? []).filter(choice => (choice.label + ' ' + (choice.summary ?? '')).toLocaleLowerCase().includes(needle))
    .map(choice => ({ value: choice.id, label: choice.label, description: choice.summary }))
})
const targets = computed(() => (active.value?.targets ?? []).map(target => ({ value: target.id, label: target.label, description: target.summary })))
const items = computed(() => {
  const indexed = new Map(sourceRows.value.map(row => [row.id, row]))
  return (draft.value ?? sourceRows.value.map(row => row.id)).flatMap(id => {
    const row = indexed.get(id)
    return row ? [{ id, title: row.label, summary: row.summary, to: row.to, row, removable: Boolean(row.remove_action) }] : []
  })
})
const same = (left: readonly string[], right: readonly string[]) => JSON.stringify(left) === JSON.stringify(right)
function open(value: CatalogListEdit) {
  active.value = value
  targetId.value = ''
  chosen.value = []
  search.value = ''
  error.value = ''
  dialog.value = true
}
watch(dialog, value => { if (!value) active.value = undefined })
function clear() {
  error.value = ''
  dialog.value = false
  editing.value = false
  selected.value = []
  draft.value = null
  draftExpected.value = null
}
function resetAndRefresh() {
  clear()
  emit('saved')
}
function reorder(id: string, direction: -1 | 1) {
  const values = draft.value?.slice()
  if (!values) return
  const index = values.indexOf(id)
  const neighbor = values[index + direction]
  if (index < 0 || !neighbor) return
  values[index] = neighbor
  values[index + direction] = id
  draft.value = values
}
async function edit(value: boolean) {
  if (busy.value) return
  if (value) {
    editing.value = true
    draft.value = sourceRows.value.map(row => row.id)
    draftExpected.value = order.value?.expected_ids.slice() ?? null
    return
  }
  if (!order.value || same(draft.value ?? [], sourceRows.value.map(row => row.id))) clear()
  else await submit(order.value)
}
async function submit(value: CatalogListEdit) {
  if (busy.value) return
  const advertised = new Set(value.choices.map(choice => choice.id))
  const expected = draftExpected.value ?? value.expected_ids
  const ordered = (draft.value ?? expected).filter(id => advertised.has(id))
  let position = 0
  const intended = expected.map(id => advertised.has(id) && ordered[position] ? ordered[position++]! : id)
  const selection = value.mode === 'add' ? chosen.value : value.mode === 'order' ? [] : selected.value
  const changes = new Set(selection.filter(id => advertised.has(id)))
  const ids = value.mode === 'add' ? [...expected, ...changes] : intended.filter(id => !changes.has(id))
  const target = value.mode === 'move' ? value.targets?.find(option => option.id === targetId.value) : undefined
  if (value.mode === 'move' && !target) return
  busy.value = true
  error.value = ''
  try {
    await writeCatalogListEdit(value, ids, expected, target)
    clear()
    emit('saved')
  } catch (cause) {
    error.value = getErrorMessage(cause, 'The list could not be saved.')
  } finally {
    busy.value = false
  }
}
async function deleteSection(value: DeleteCatalogSection, id: string) {
  if (busy.value || !await confirm.open({ title: value.title, description: value.detail, confirmLabel: value.label, cancelLabel: value.cancel_label })) return
  busy.value = true
  removingId.value = id
  error.value = ''
  try {
    await applicationFetch(value.path, { method: 'DELETE', validate: (value): value is Record<string, unknown> => isRecord(value) && value.success === true && value.collection_id === id })
    if (draft.value) draft.value = draft.value.filter(item => item !== id)
    if (draftExpected.value) draftExpected.value = draftExpected.value.filter(item => item !== id)
    emit('saved')
  } catch (cause) {
    error.value = getErrorMessage(cause, 'The section could not be deleted.')
  } finally {
    busy.value = false
    removingId.value = null
  }
}
async function finishBeforeNavigation() {
  if (busy.value) return false
  if (editing.value) await edit(false)
  return !editing.value
}
onBeforeRouteLeave(finishBeforeNavigation)
onBeforeRouteUpdate(finishBeforeNavigation)
</script>
