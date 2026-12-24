<template>
  <DashboardIndexPanel id="product-agreement" :title="label" column="leaf">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="busy" />
    </template>
    <UAlert v-if="p.loadError.value || error" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.loadError.value || error || ''" />
    <template v-if="product && loaded">
      <p class="text-sm text-muted">{{ p.agreementTemplate.value?.agreement_template_intro }}</p>
      <URadioGroup v-model="mode" variant="card" class="mt-6" :items="modes" :disabled="busy" data-testid="agreement-mode" />

      <!-- A PDF every guest signs on their booking, as today. -->
      <template v-if="mode === 'pdf'">
        <div v-if="product.agreement" class="mt-6 overflow-hidden rounded-2xl border border-default" data-testid="listing-agreement">
          <iframe :src="product.agreement.public_url" :title="product.agreement.file_name ?? label" class="h-80 w-full bg-elevated" />
          <div class="px-4 py-3.5"><p class="truncate text-sm font-medium text-highlighted">{{ product.agreement.file_name ?? label }}</p></div>
        </div>
        <DashboardEmptyState v-else illustration="/images/empty-states/documents.webp" :title="$t('cms.no_agreement_pdf')" />
        <UButton class="mt-5 w-full justify-center" :label="product.agreement ? $t('cms.replace_pdf') : $t('cms.upload_a_pdf')" color="neutral" variant="outline" size="lg" :loading="busy" :disabled="busy" @click="picker?.click()" />
        <p class="mt-4 text-xs text-muted">{{ $t('cms.bookings_already_made_keep_the_version_they_signed') }}</p>
      </template>

      <!-- The business's own text, filled from each booking when it is sent. -->
      <template v-else-if="mode === 'template'">
        <div class="mt-6 flex flex-wrap gap-2" data-testid="template-fields">
          <UButton v-for="field in p.agreementTemplate.value!.agreement_template_fields" :key="field.key" size="xs" color="neutral" variant="outline" :disabled="busy" :label="field.label" @click="insert(field.key)" />
        </div>
        <UTextarea ref="editor" v-model="draft" class="mt-3 w-full" :disabled="busy" :rows="18" :maxlength="p.agreementTemplate.value!.agreement_template_max_length" :placeholder="$t('cms.write_your_wording_here_choose_a_field_above_to_fill_it_in')" data-testid="template-text" />
        <p class="mt-2 text-xs text-muted">{{ $t('cms.value_1_value_2_start_a_line_with_for_a_heading_signature', { value_1: draft.length.toLocaleString(locale), value_2: p.agreementTemplate.value!.agreement_template_max_length.toLocaleString(locale) }) }}</p>
        <UButton class="mt-5 w-full justify-center" :label="$t('cms.save')" color="neutral" size="lg" :loading="busy" :disabled="busy || !draft.trim() || draft === saved" data-testid="template-save" @click="saveTemplate" />
      </template>

      <UButton v-else-if="product.agreement || saved !== null" class="mt-6 w-full justify-center" :label="$t('cms.remove_the_agreement')" color="neutral" variant="outline" size="lg" :loading="busy" :disabled="busy" @click="removeAll" />
      <input ref="picker" type="file" accept="application/pdf" class="hidden" @change="picked">
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { agreementLabel } from '~/shared/agreements'
import type { AgreementTemplateField } from '~/shared/agreement-templates'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const dashboardApi = useDashboardApi()
const product = computed(() => p.product.value)
const label = computed(() => product.value ? agreementLabel(product.value.kind, false, locale.value) : t('cms.agreement'))
const api = `/api/editor/organizations/${encodeURIComponent(p.organizationId)}`
const templateApi = computed(() => `${api}/products/${encodeURIComponent(product.value!.id)}/agreement-template`)
const { upload } = useMediaUpload(api)
const picker = ref<HTMLInputElement | null>(null)
const editor = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
const busy = ref(false)
const error = ref('')
const loaded = ref(false)
/** The template as saved and read back; null when the listing has none. */
const saved = ref<string | null>(null)
const draft = ref('')
const mode = ref<'pdf' | 'template' | 'none'>('none')

const modes = computed(() => [
  { value: 'pdf', get label() { return t('cms.upload_a_pdf') }, get description() { return t('cms.the_same_document_for_every_booking') } },
  { value: 'template', get label() { return t('cms.write_your_template') }, get description() { return t('cms.your_own_wording_filled_in_from_each_booking_value_1', { value_1: product.value?.kind === 'service' ? t('cms.names_dates_fees') : '.' }) } },
  { value: 'none', get label() { return t('cms_semantics.no_automatic_agreement') }, get description() { return t('cms.send_a_document_from_a_booking_when_you_need_one') } },
])

function load() {
  const answer = p.agreementTemplate.value
  if (!answer) { loaded.value = false; return }
  saved.value = answer.agreement_template_text
  draft.value = answer.agreement_template_text ?? ''
  mode.value = answer.agreement_template_text !== null ? 'template' : product.value?.agreement ? 'pdf' : 'none'
  loaded.value = true
}
watch(p.agreementTemplate, load, { immediate: true })

function insert(field: AgreementTemplateField) {
  const token = `{{${field}}}`
  const area = editor.value?.textareaRef
  const at = area ? area.selectionStart : draft.value.length
  draft.value = `${draft.value.slice(0, at)}${token}${draft.value.slice(area ? area.selectionEnd : at)}`
  void nextTick(() => {
    area?.focus()
    area?.setSelectionRange(at + token.length, at + token.length)
  })
}

async function run(work: () => Promise<void>, message: string) {
  busy.value = true
  error.value = ''
  try {
    await work()
    await p.reload()
    load()
  } catch (failure) {
    error.value = getErrorMessage(failure, message)
  } finally {
    busy.value = false
  }
}

const placePdf = (assetId: string | null) => dashboardApi(`${api}/media/placements`, {
  method: 'PUT', validate: isRecord,
  body: { placement: { owner_type: 'product', owner_id: product.value!.id, slot: 'agreement' }, asset_ids: assetId ? [assetId] : [] },
})
const isTemplateAnswer = (value: unknown): value is { text: string | null } => isRecord(value) && (value.text === null || typeof value.text === 'string')
const putTemplate = (text: string | null) => dashboardApi(templateApi.value, { method: 'PUT', body: { text }, validate: isTemplateAnswer })

// The listing has one agreement: the server removes an uploaded PDF in the same write.
function saveTemplate() {
  void run(async () => { await putTemplate(draft.value) }, 'The template could not be saved')
}

function picked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  void run(async () => {
    const uploaded = await upload(file)
    if (!uploaded) throw new Error(t('cms.choose_a_pdf_up_to_20_mb'))
    await placePdf(uploaded.asset_id)
    if (saved.value !== null) await putTemplate(null)
  }, 'The PDF could not be uploaded')
}

function removeAll() {
  void run(async () => {
    if (product.value?.agreement) await placePdf(null)
    if (saved.value !== null) await putTemplate(null)
  }, 'The agreement could not be removed')
}
</script>
