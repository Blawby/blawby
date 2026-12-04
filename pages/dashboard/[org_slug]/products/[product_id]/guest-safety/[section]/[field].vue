<template>
  <DashboardLeafPanel
    id="product-guest-safety-detail"
    :title="detail?.title ?? $t('cms.safety_details')"
    :lead="detail?.description"
    :saving="continuing || p.saving.value"
    :disabled="!detail || draft.length > STAY_SAFETY_DETAILS_LIMIT || Boolean(p.loadError.value)"
    :error="p.loadError.value || error"
    :save-label="$t('cms.continue')"
    desktop-cancel
    @cancel="cancel"
    @save="continueDraft"
  >
    <template v-if="detail && !p.loadError.value">
      <UFormField :label="detail.title" :hint="`${draft.length}/${STAY_SAFETY_DETAILS_LIMIT}`">
        <UTextarea v-model="draft" :aria-label="detail.title" :rows="6" :maxlength="STAY_SAFETY_DETAILS_LIMIT" :disabled="continuing || p.saving.value" autofocus class="w-full" />
      </UFormField>
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { isNavigationFailure } from 'vue-router'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { staySafetySections, staySafetyFields, staySafetyDetailFields, STAY_SAFETY_DETAILS_LIMIT, type StaySafetyDetailKey, type StaySafetySection } from '~/shared/stay-safety'
import { getErrorMessage } from '~/utils/errors'
import { STAY_ALARM_AMENITIES, stayAlarmDetails, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability } from '~/shared/stay-listing'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const level = useRouteLevel()
const detail = computed(() => {
  const section = String(route.params.section)
  if (!Object.hasOwn(staySafetySections(registryLocale.value), section)) return null
  const group = staySafetySections(registryLocale.value)[section as StaySafetySection]
  const key = String(route.params.field)
  const flag = group.fields.find(flag => staySafetyFields(registryLocale.value)[flag].detailsKey === key)
  if (flag && p.form.details[flag] === true) return { key: staySafetyFields(registryLocale.value)[flag].detailsKey, title: staySafetyFields(registryLocale.value)[flag].name, description: staySafetyFields(registryLocale.value)[flag].description }
  const alarm = section === 'devices' ? STAY_ALARM_AMENITIES.find(code => STAY_ALARM_DETAIL_KEYS[code] === key) : undefined
  if (alarm && stayAmenityAvailability(p.form.stay_amenity_answers, alarm) === true) return { key: STAY_ALARM_DETAIL_KEYS[alarm], title: stayAlarmDetails(registryLocale.value)[alarm].name, description: stayAlarmDetails(registryLocale.value)[alarm].description }
  if ('textKey' in group && group.textKey === key) return { key: group.textKey, title: staySafetyDetailFields(registryLocale.value)[group.textKey].name, description: staySafetyDetailFields(registryLocale.value)[group.textKey].description }
  return null
})
const entry = ref<string | undefined>()
const draft = ref('')
const error = ref('')
const continuing = ref(false)
watch(() => [route.params.product_id, detail.value?.key], () => {
  const value = detail.value ? p.form.details[detail.value.key] : undefined
  entry.value = typeof value === 'string' ? value : undefined
  draft.value = entry.value ?? ''
  error.value = ''
}, { immediate: true })

function restoreEntry(key: StaySafetyDetailKey) {
  if (entry.value === undefined) Reflect.deleteProperty(p.form.details, key)
  else p.form.details[key] = entry.value
}
function cancel() {
  if (detail.value) restoreEntry(detail.value.key)
  draft.value = entry.value ?? ''
  error.value = ''
}
async function continueDraft() {
  if (!detail.value || draft.value.length > STAY_SAFETY_DETAILS_LIMIT || continuing.value) return
  const key = detail.value.key
  const text = draft.value
  continuing.value = true
  error.value = ''
  if (text.trim()) p.form.details[key] = text
  else Reflect.deleteProperty(p.form.details, key)
  try {
    if (!level.to.value) throw new Error(t('cms.the_safety_section_could_not_be_found'))
    const result = await navigateTo(level.to.value)
    if (isNavigationFailure(result)) throw result
  } catch (cause) {
    restoreEntry(key)
    error.value = getErrorMessage(cause, t('cms.the_safety_details_could_not_be_continued'))
  } finally {
    continuing.value = false
  }
}
watchEffect(() => {
  if (p.product.value && !p.loadError.value && (p.product.value.kind !== 'stay' || !detail.value)) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
</script>
