<template>
  <DashboardIndexPanel v-if="level.child.value" id="product-guest-safety-section" :title="group?.label ?? $t('cms.guest_safety')" column="leaf">
    <template #leading>
      <DashboardNavbarLeading :to="router.resolve({ path: level.path.value, query: route.query }).fullPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.loadError.value || p.saveError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.loadError.value || p.saveError.value || ''" />
    <EditorNavigationList v-if="group && !p.loadError.value" :groups="detailGroups" :active-item="level.child.value" />
  </DashboardIndexPanel>
  <DashboardLeafPanel
    v-else
    id="product-guest-safety-section"
    :title="group?.label ?? $t('cms.guest_safety')"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value || !section || Boolean(detailsError)"
    :error="p.loadError.value || p.saveError.value || detailsError"
    desktop-cancel
    @cancel="revert"
    @save="save"
  >
    <div v-if="group && p.product.value?.kind === 'stay' && !p.loadError.value" class="divide-y divide-default">
      <div v-for="field in fields" :key="field.key" class="py-6 first:pt-0">
        <div class="flex items-center justify-between gap-6">
          <div class="min-w-0">
            <p class="text-base text-highlighted">{{ field.name }}</p>
            <p class="mt-2 text-sm text-muted">{{ field.description }}</p>
          </div>
          <ToggleGroupRoot
            type="single"
            :model-value="p.form.details[field.key] === true ? 'yes' : p.form.details[field.key] === false ? 'no' : undefined"
            :disabled="p.saving.value"
            :aria-label="field.name"
            class="flex shrink-0 gap-3"
            @update:model-value="setFlag(field.key, $event)"
          >
            <ToggleGroupItem value="no" as-child>
              <UButton icon="i-lucide-x" :aria-label="$t('cms.no')" color="neutral" variant="outline" square class="size-12 justify-center rounded-full data-[state=on]:bg-inverted data-[state=on]:text-inverted" />
            </ToggleGroupItem>
            <ToggleGroupItem value="yes" as-child>
              <UButton icon="i-lucide-check" :aria-label="$t('cms.yes')" color="neutral" variant="outline" square class="size-12 justify-center rounded-full data-[state=on]:bg-inverted data-[state=on]:text-inverted" />
            </ToggleGroupItem>
          </ToggleGroupRoot>
        </div>
        <div v-if="p.form.details[field.key] === true" class="mt-4">
          <p v-if="typeof p.form.details[field.detailsKey] === 'string'" class="mb-2 whitespace-pre-wrap break-words text-sm text-muted">{{ p.form.details[field.detailsKey] }}</p>
          <UButton :to="p.sectionPath(`guest-safety/${section}/${field.detailsKey}`)" :label="p.form.details[field.detailsKey] ? $t('cms.edit_details') : $t('cms.add_details')" :aria-label="$t('cms.value_1_details', { value_1: field.name })" color="neutral" variant="link" :disabled="p.saving.value" class="px-0 underline" />
        </div>
      </div>
      <div v-if="textKey" class="py-6">
        <h2 class="text-base text-highlighted">{{ staySafetyDetailFields(registryLocale)[textKey].name }}</h2>
        <p v-if="typeof p.form.details[textKey] === 'string'" class="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{{ p.form.details[textKey] }}</p>
        <UButton :to="p.sectionPath(`guest-safety/${section}/${textKey}`)" :label="p.form.details[textKey] ? $t('cms.edit_details') : $t('cms.add_details')" :aria-label="staySafetyDetailFields(registryLocale)[textKey].name" color="neutral" variant="link" :disabled="p.saving.value" class="mt-2 px-0 underline" />
      </div>
      <template v-if="section === 'devices'">
        <div v-for="alarm in alarms" :key="alarm.code" class="py-6">
          <div class="flex items-center justify-between gap-6">
            <div class="min-w-0">
              <p class="text-base text-highlighted">{{ alarm.label }}</p>
              <p class="mt-2 text-sm text-muted">{{ alarm.description }}</p>
              <p v-if="alarm.available === null" class="mt-2 text-sm text-muted">{{ $t('cms.not_specified') }}</p>
            </div>
            <ToggleGroupRoot type="single" :model-value="alarm.available === null ? undefined : alarm.available ? 'yes' : 'no'" :disabled="p.saving.value" :aria-label="alarm.label" class="flex shrink-0 gap-3" @update:model-value="setAlarm(alarm.code, $event)">
              <ToggleGroupItem value="no" as-child><UButton icon="i-lucide-x" :aria-label="$t('cms.no')" color="neutral" variant="outline" square class="size-12 justify-center rounded-full data-[state=on]:bg-inverted data-[state=on]:text-inverted" /></ToggleGroupItem>
              <ToggleGroupItem value="yes" as-child><UButton icon="i-lucide-check" :aria-label="$t('cms.yes')" color="neutral" variant="outline" square class="size-12 justify-center rounded-full data-[state=on]:bg-inverted data-[state=on]:text-inverted" /></ToggleGroupItem>
            </ToggleGroupRoot>
          </div>
          <div v-if="alarm.available === true" class="mt-4">
            <p v-if="typeof p.form.details[alarm.detailsKey] === 'string'" class="mb-2 whitespace-pre-wrap break-words text-sm text-muted">{{ p.form.details[alarm.detailsKey] }}</p>
            <UButton :to="p.sectionPath(`guest-safety/devices/${alarm.detailsKey}`)" :label="p.form.details[alarm.detailsKey] ? $t('cms.edit_details') : $t('cms.add_details')" :aria-label="$t('cms.value_1_details', { value_1: alarm.label })" color="neutral" variant="link" :disabled="p.saving.value" class="px-0 underline" />
          </div>
        </div>
      </template>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { ToggleGroupItem, ToggleGroupRoot } from 'reka-ui'
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { staySafetySections, staySafetyFields, staySafetyDetailFields, STAY_SAFETY_DETAILS_LIMIT, staySafetySectionKeys, type StaySafetyFlag, type StaySafetySection } from '~/shared/stay-safety'
import { stayAmenities, STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability } from '~/shared/stay-listing'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
const router = useRouter()
const level = useRouteLevel()
const section = computed<StaySafetySection | null>(() => Object.hasOwn(staySafetySections(registryLocale.value), String(route.params.section)) ? String(route.params.section) as StaySafetySection : null)
const group = computed(() => section.value ? staySafetySections(registryLocale.value)[section.value] : null)
const fields = computed(() => group.value?.fields.map(key => ({ key, ...staySafetyFields(registryLocale.value)[key] })) ?? [])
const textKey = computed(() => group.value && 'textKey' in group.value ? group.value.textKey : null)
const detailsError = computed(() => section.value && staySafetySectionKeys(section.value).some((key) => {
  const value = p.form.details[key]
  return typeof value === 'string' && value.length > STAY_SAFETY_DETAILS_LIMIT
})
  ? t('cms.safety_details_must_be_value_1_characters_or_fewer', { value_1: STAY_SAFETY_DETAILS_LIMIT }) : '')
const alarms = computed(() => STAY_ALARM_AMENITIES.map(code => ({ code, ...stayAmenities(registryLocale.value)[code], detailsKey: STAY_ALARM_DETAIL_KEYS[code], available: stayAmenityAvailability(p.form.stay_amenity_answers, code) })))
const detailGroups = computed<EditorNavigationGroup[]>(() => {
  const items: EditorNavigationGroup['items'] = fields.value.filter(field => p.form.details[field.key] === true).map((field) => {
    const value = p.form.details[field.detailsKey]
    return { id: field.detailsKey, label: field.name, get summary() { return typeof value === 'string' ? value : t('cms.add_details') }, to: p.sectionPath(`guest-safety/${section.value}/${field.detailsKey}`) }
  })
  const key = textKey.value
  if (key) {
    const value = p.form.details[key]
    items.push({ id: key, label: staySafetyDetailFields(registryLocale.value)[key].name, get summary() { return typeof value === 'string' ? value : t('cms.add_details') }, to: p.sectionPath(`guest-safety/${section.value}/${key}`) })
  }
  if (section.value === 'devices') for (const alarm of alarms.value.filter(alarm => alarm.available === true)) {
    const value = p.form.details[alarm.detailsKey]
    items.push({ id: alarm.detailsKey, label: alarm.label, get summary() { return typeof value === 'string' ? value : t('cms.add_details') }, to: p.sectionPath(`guest-safety/devices/${alarm.detailsKey}`) })
  }
  return [{ id: 'safety-details', items }]
})

function setFlag(key: StaySafetyFlag, value: unknown) {
  if (value === 'yes' || value === 'no') p.form.details[key] = value === 'yes'
  else Reflect.deleteProperty(p.form.details, key)
  if (value !== 'yes') Reflect.deleteProperty(p.form.details, staySafetyFields(registryLocale.value)[key].detailsKey)
}
function setAlarm(code: typeof STAY_ALARM_AMENITIES[number], value: unknown) {
  p.form.stay_amenity_answers = p.form.stay_amenity_answers.filter(answer => answer.code !== code)
  if (value === 'yes' || value === 'no') p.form.stay_amenity_answers.push({ code, available: value === 'yes' })
  if (value !== 'yes') Reflect.deleteProperty(p.form.details, STAY_ALARM_DETAIL_KEYS[code])
}
function revert() {
  if (section.value) p.revert(section.value)
}
async function save() {
  if (section.value && !detailsError.value) await p.save(level.to.value ?? undefined, section.value)
}
watchEffect(() => {
  if (p.product.value && !p.loadError.value && (p.product.value.kind !== 'stay' || !section.value)) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
onBeforeRouteLeave(revert)
onBeforeRouteUpdate((to, from) => {
  const previousSection = 'section' in from.params ? String(from.params.section) : ''
  const nextSection = 'section' in to.params ? String(to.params.section) : ''
  if (nextSection !== previousSection && Object.hasOwn(staySafetySections(registryLocale.value), previousSection)) p.revert(previousSection as StaySafetySection)
})
</script>
