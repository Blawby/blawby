<template>
  <UModal v-model:open="open" :title="report ? $t('cms.new_maintenance_job') : $t('cms.add_a_task')" data-testid="task-create">
    <template #body>
      <form id="task-create-form" class="space-y-4" @submit.prevent="save">
        <UFormField :label="$t('cms.what_needs_doing')" required>
          <UInput v-model="title" :maxlength="200" required class="w-full" :placeholder="$t('cms.describe_the_task')" />
        </UFormField>
        <UCheckbox v-if="!report" v-model="repair" :label="$t('cms.this_task_is_a_repair')" />
        <UFormField v-if="maintenance" :label="$t('cms.where')" required>
          <USelect v-model="placeKey" :items="placeItems" :loading="!options && !failure" class="w-full" :placeholder="$t('cms.choose_a_listing_or_location')" />
        </UFormField>
        <UFormField :label="$t('cms.instructions')">
          <UTextarea v-model="notes" :maxlength="5000" :rows="3" class="w-full" />
        </UFormField>
        <UFormField :label="$t('cms.due')">
          <UInput v-model="due" type="date" class="w-full" />
        </UFormField>
        <UFormField :label="$t('cms.assigned')" :required="maintenance">
          <USelect v-model="assignedSelection" :items="assigneeItems" class="w-full" />
        </UFormField>
        <UFormField v-if="claimRole && (claimOptions?.listings.length ?? 0) > 1" :label="$t('cms.listing')" required>
          <USelect v-model="listingId" :items="(claimOptions?.listings ?? []).map(listing => ({ value: listing.listing_id, label: listing.label }))" class="w-full" />
        </UFormField>
        <p v-if="report" class="rounded-xl bg-elevated px-3 py-2 text-sm text-muted" data-testid="task-create-report">
          {{ report.photos === 0 ? $t('cms_semantics.job_message', { guest: report.guest }) : report.photos === 1 ? $t('cms_semantics.job_photo', { guest: report.guest }) : $t('cms_semantics.job_photos', { guest: report.guest, count: report.photos }) }} </p>
        <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :label="$t('cms.cancel')" @click="open = false" />
        <UButton type="submit" form="task-create-form" color="neutral" :label="report ? $t('cms.create') : $t('cms.add')" :loading="busy" :disabled="!ready" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { BusinessToday } from '~/shared/dashboard-today'
import type { MaintenancePlace, TaskPerson, TaskView } from '~/server/domain/tasks'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


/**
 * Adds a task or a maintenance job. From a guest's message (`report`) it is a
 * maintenance job about that message, at the place the conversation is about.
 */
const props = defineProps<{
  organizationId: string
  assignees?: TaskPerson[]
  claimOptions?: BusinessToday['claim_options'] | null
  report?: { message_id: string; product_id: string | null; location_id: string | null; guest: string; photos: number }
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ created: [task: TaskView] }>()

type Options = { places: MaintenancePlace[]; assignees: TaskPerson[] }
const repair = ref(false)
const maintenance = computed(() => Boolean(props.report) || repair.value)
const title = ref('')
const notes = ref('')
const due = ref('')
const assigneeKey = ref('none')
const assigneeSelection = ref('none')
const claimRole = computed(() => !maintenance.value && assigneeSelection.value.startsWith('role:') ? assigneeSelection.value.slice(5) : null)
const assignedMemberId = computed(() => {
  if (maintenance.value) return assigneeKey.value
  return assigneeSelection.value.startsWith('member:') ? assigneeSelection.value.slice(7) : null
})
const listingId = ref('')
const placeKey = ref<string | undefined>(undefined)
const options = ref<Options | null>(null)
const busy = ref(false)
const failure = ref<string | null>(null)
// One key per request, kept across retries of the same draft.
const idempotencyKey = ref(crypto.randomUUID())
const assignees = computed(() => props.assignees ?? [])
const assignedSelection = computed({
  get: () => maintenance.value ? assigneeKey.value : assigneeSelection.value,
  set: (value: string) => { if (maintenance.value) assigneeKey.value = value; else assigneeSelection.value = value },
})
const assigneeItems = computed(() => {
  if (maintenance.value) return (options.value?.assignees ?? []).map(person => ({ label: person.name, value: person.id }))
  const items: Array<{ label: string; value: string }> = [{ get label() { return t('cms.unassigned') }, value: 'none' }]
  if (props.claimOptions?.roles.length) {
    for (const role of props.claimOptions.roles) {
      items.push({ get label() { return t('cms.any_value_1_claimable', { value_1: role.label }) }, value: `role:${role.value}` })
    }
  }
  for (const person of assignees.value) {
    items.push({ label: person.name, value: `member:${person.id}` })
  }
  return items
})
const keyOf = (place: Pick<MaintenancePlace, 'product_id' | 'location_id'>) => `${place.product_id ?? ''}|${place.location_id ?? ''}`
const placeItems = computed(() => (options.value?.places ?? []).map(place => ({ value: keyOf(place), label: place.label })))
const place = computed(() => options.value?.places.find(candidate => keyOf(candidate) === placeKey.value) ?? null)
const ready = computed(() => Boolean(title.value.trim()) && (maintenance.value
  ? Boolean(place.value && assigneeKey.value !== 'none')
  : !claimRole.value || Boolean(listingId.value || (props.claimOptions?.listings.length ?? 0) <= 1)))
const isTaskResult = (value: unknown): value is { task: TaskView } => isRecord(value) && isRecord(value.task) && typeof value.task.id === 'string'
const isOptions = (value: unknown): value is Options => isRecord(value) && Array.isArray(value.places) && Array.isArray(value.assignees)

watch(open, (isOpen) => {
  if (!isOpen) return
  title.value = ''; notes.value = ''; due.value = ''; failure.value = null
  repair.value = Boolean(props.report)
  assigneeKey.value = assignees.value.find(person => person.you)?.id ?? 'none'
  const youMember = assignees.value.find(person => person.you)
  assigneeSelection.value = youMember ? `member:${youMember.id}` : 'none'
  listingId.value = props.claimOptions?.listings[0]?.listing_id ?? ''
  placeKey.value = undefined
  idempotencyKey.value = crypto.randomUUID()
}, { immediate: true })

// Options belong to one organization.
watch(() => props.organizationId, () => { options.value = null })

// Where a repair can be sent and who can do it, read when the sheet becomes a maintenance job.
watch([open, maintenance], async ([isOpen, isMaintenance]) => {
  if (!isOpen || !isMaintenance) return
  try {
    options.value ??= await applicationFetch(`/api/organizations/${encodeURIComponent(props.organizationId)}/tasks/maintenance-options`, { validate: isOptions })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.places_and_people_for_maintenance_could_not_be_loaded'))
    return
  }
  const loaded = options.value
  // From a conversation: the place it is about; the person creating it when they can do it.
  const report = props.report
  const about = report && loaded.places.find(candidate => candidate.product_id === report.product_id && candidate.location_id === report.location_id)
  placeKey.value ??= about ? keyOf(about) : undefined
  if (!loaded.assignees.some(person => person.id === assigneeKey.value)) assigneeKey.value = loaded.assignees.find(person => person.you)?.id ?? 'none'
}, { immediate: true })

async function save() {
  const draft = idempotencyKey.value
  busy.value = true
  failure.value = null
  try {
    const resolvedProductId = claimRole.value ? (listingId.value || (props.claimOptions?.listings[0]?.listing_id ?? null)) : null
    const result = await applicationFetch(`/api/organizations/${encodeURIComponent(props.organizationId)}/tasks`, { method: 'POST', validate: isTaskResult, body: {
      title: title.value.trim(), notes: notes.value.trim() || null,
      // The end of the chosen day on this device's clock.
      due_at: due.value ? new Date(`${due.value}T23:59:00`).toISOString() : null,
      ...(maintenance.value
        ? { kind: 'maintenance', product_id: place.value!.product_id, location_id: place.value!.location_id, assigned_member_id: assigneeKey.value,
            ...(props.report ? { source_message_id: props.report.message_id } : {}) }
        : { assigned_member_id: assignedMemberId.value,
            ...(claimRole.value ? { claim_role: claimRole.value, product_id: resolvedProductId } : {}) }),
      idempotency_key: idempotencyKey.value,
    } })
    // A draft opened since this request was sent stays open.
    if (draft !== idempotencyKey.value) return
    emit('created', result.task)
    open.value = false
  } catch (cause) {
    if (draft !== idempotencyKey.value) return
    failure.value = getErrorMessage(cause, maintenance.value ? t('cms.the_maintenance_job_could_not_be_created') : t('cms.the_task_could_not_be_added'))
  } finally {
    busy.value = false
  }
}
</script>
