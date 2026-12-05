<template>
  <UModal :open="true" :title="screen?.title ?? undefined" :dismissible="!busy" @update:open="value => { if (!value) dismiss() }">
    <template #body>
      <DashboardContentLoading v-if="pending" label="Loading form" />
      <form v-else :id="formId" class="space-y-4" @submit.prevent="save">
        <template v-for="field in visibleFields" :key="field.key">
          <UCheckbox v-if="field.kind === 'toggle'" :model-value="draft[field.key] === 'true'" :label="field.label"
            @update:model-value="value => { draft[field.key] = String(value === true) }" />
          <UFormField v-else :label="field.label" :required="field.optional === false" :description="field.hint">
            <UTextarea v-if="field.kind === 'textarea'" v-model="draft[field.key]" :maxlength="field.max_length" :placeholder="field.placeholder" :rows="3" class="w-full" />
            <USelect v-else-if="field.kind === 'select'" v-model="draft[field.key]" :items="field.choices" :placeholder="field.placeholder" class="w-full" />
            <UInput v-else v-model="draft[field.key]" :type="field.kind === 'date' ? 'date' : 'text'" :maxlength="field.max_length"
              :required="field.optional === false" :placeholder="field.placeholder" class="w-full" />
          </UFormField>
        </template>
        <p v-for="row in screen?.rows" :key="row.id" :data-testid="row.id" class="rounded-xl bg-elevated px-3 py-2 text-sm text-muted">
          {{ row.summary ?? row.label }}
        </p>
        <UAlert v-if="failure || error" color="error" variant="soft" :description="failure || getErrorMessage(error, 'The form could not be loaded')" />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :label="screen?.cancel_label ?? 'Close'" :disabled="busy" @click="dismiss" />
        <UButton v-if="screen?.save_label" type="submit" :form="formId" color="neutral" :label="screen.save_label" :loading="busy" :disabled="!ready" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { isCatalogScreenDocument, type CatalogField, type CatalogScreenDocument } from '~/shared/catalog-screen'
import type { DashboardDocumentReference } from '~/shared/dashboard-presentation'
import { getErrorMessage } from '~/utils/errors'

type FormScreen = CatalogScreenDocument & { form: NonNullable<CatalogScreenDocument['form']> }
const props = defineProps<{ document: DashboardDocumentReference; formId: string }>()
const emit = defineEmits<{ dismiss: [destination?: string]; saved: [message?: string] }>()
const isForm = (value: unknown): value is FormScreen => isCatalogScreenDocument(value) && Boolean(value.form) &&
  value.fields.every(field => ['text', 'textarea', 'toggle', 'select', 'date'].includes(field.kind))
const { data: screen, pending, error } = useAsyncData(
  () => `dashboard-create-form:${props.document.endpoint}`,
  (_app, { signal }) => applicationFetch(props.document.endpoint, { validate: isForm, signal }),
  { server: false, getCachedData: () => undefined },
)
const draft = ref<Record<string, string>>({})
const busy = ref(false)
const failure = ref('')
let idempotencyKey = crypto.randomUUID()
watch(screen, value => {
  if (!value) return
  draft.value = Object.fromEntries(value.fields.map(field => [field.key, field.value]))
  idempotencyKey = crypto.randomUUID()
}, { immediate: true })
const visibleFields = computed(() => (screen.value?.fields ?? []).filter(field =>
  field.visible_when?.every(condition => condition.values.includes(draft.value[condition.field] ?? '')) ?? true))
const fieldValue = (field: CatalogField) => {
  const value = draft.value[field.key] ?? ''
  return field.trim ? value.trim() : value
}
const ready = computed(() => Boolean(screen.value) && visibleFields.value.every(field => {
  const value = fieldValue(field)
  if (!value) return field.optional !== false
  if (field.max_length && value.length > field.max_length) return false
  return !field.choices || field.choices.some(choice => choice.value === value)
}))

function dismiss() {
  if (!busy.value) emit('dismiss', screen.value?.form.return_to)
}

function responseId(value: unknown, recordKey: string) {
  if (!isRecord(value)) return null
  const record = value[recordKey]
  return isRecord(record) && typeof record.id === 'string' && record.id ? record.id : null
}

async function save() {
  const form = screen.value?.form
  if (!form || !ready.value || busy.value) return
  busy.value = true
  failure.value = ''
  try {
    const body = { ...form.body, idempotency_key: idempotencyKey } as Record<string, string | number | boolean | null>
    for (const field of visibleFields.value) {
      const value = fieldValue(field)
      const choice = field.choices?.find(option => option.value === value)
      if (choice?.body) Object.assign(body, choice.body)
      if (!field.submit) continue
      if (!value && field.empty_as_null) body[field.submit.key] = null
      else if (field.submit.format === 'local_end_of_day' && value) body[field.submit.key] = new Date(`${value}T23:59:00`).toISOString()
      else body[field.submit.key] = value
    }
    const result = await applicationFetch<unknown>(form.path, { method: form.method, body, validate: (value): value is unknown => Boolean(responseId(value, form.record_key)) })
    const id = responseId(result, form.record_key)!
    await applicationFetch(form.readback_path_template.replace('{record_id}', encodeURIComponent(id)), {
      validate: (value): value is unknown => responseId(value, form.record_key) === id,
    })
    emit('saved', form.success)
    emit('dismiss', form.return_to)
  } catch (cause) {
    failure.value = getErrorMessage(cause, form.error)
  } finally {
    busy.value = false
  }
}
</script>
