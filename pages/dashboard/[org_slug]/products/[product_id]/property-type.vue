<template>
  <DashboardLeafPanel
    id="product-property-type"
    :title="p.sectionLabels['property-type']"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :save-label="p.saveLabel.value"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.save"
  >
    <div v-if="(p.isNew.value || p.product.value) && !p.loadError.value" class="space-y-8">
      <UFormField :label="$t('cms.which_is_most_like_your_place')">
        <USelect
          v-model="selectedGroup"
          :items="groupItems"
          :disabled="p.saving.value"
          :placeholder="$t('cms.choose_a_property_group')"
          :aria-label="$t('cms.which_is_most_like_your_place')"
          size="xl"
          class="w-full"
        />
      </UFormField>

      <UFormField :label="$t('cms.property_type')" :description="typeDescription" :error="p.propertyTypeErrors.value.property_type">
        <USelect
          v-model="selectedType"
          :items="typeItems"
          :disabled="p.saving.value || !p.form.stay_property_type_group"
          :placeholder="$t('cms.choose_a_property_type')"
          :aria-label="$t('cms.property_type')"
          size="xl"
          class="w-full"
        />
        <UButton
          v-if="p.form.stay_property_type_group || p.form.stay_property_type"
          :label="$t('cms.clear_property_type')"
          color="neutral"
          variant="link"
          :disabled="p.saving.value"
          class="mt-2 px-0"
          @click="clearPropertyType"
        />
      </UFormField>

      <UFormField :label="$t('cms.listing_type')" :description="listingDescription">
        <USelect
          v-model="selectedListingType"
          :items="listingItems"
          :disabled="p.saving.value"
          :placeholder="$t('cms.choose_a_listing_type')"
          :aria-label="$t('cms.listing_type')"
          size="xl"
          class="w-full"
        />
        <UButton
          v-if="p.form.stay_listing_type"
          :label="$t('cms.clear_listing_type')"
          color="neutral"
          variant="link"
          :disabled="p.saving.value"
          class="mt-2 px-0"
          @click="p.form.stay_listing_type = null"
        />
      </UFormField>

      <UFormField :error="p.propertyTypeErrors.value.total_floors">
        <div class="flex items-center justify-between gap-4">
          <label for="stay-total-floors" class="text-base text-highlighted">{{ $t('cms.how_many_floors_in_the_building') }}</label>
          <UInputNumber
            id="stay-total-floors"
            :model-value="p.form.stay_total_floors.trim() ? Number(p.form.stay_total_floors) : null"
            :min="1"
            :step="1"
            :disabled="p.saving.value"
            :increment="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
            :decrement="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
            variant="none"
            class="w-36 shrink-0"
            :aria-label="$t('cms.how_many_floors_in_the_building')"
            @update:model-value="p.form.stay_total_floors = $event == null ? '' : String($event)"
          />
        </div>
      </UFormField>

      <UFormField :error="p.propertyTypeErrors.value.listing_floor">
        <div class="flex items-center justify-between gap-4">
          <label for="stay-listing-floor" class="text-base text-highlighted">{{ $t('cms.which_floor_is_the_listing_on') }}</label>
          <UInputNumber
            id="stay-listing-floor"
            :model-value="p.form.stay_listing_floor.trim() ? Number(p.form.stay_listing_floor) : null"
            :min="1"
            :max="listingFloorMax"
            :step="1"
            :disabled="p.saving.value"
            :increment="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
            :decrement="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
            variant="none"
            class="w-36 shrink-0"
            :aria-label="$t('cms.which_floor_is_the_listing_on')"
            @update:model-value="p.form.stay_listing_floor = $event == null ? '' : String($event)"
          />
        </div>
      </UFormField>

      <UFormField :label="$t('cms.year_built')" :error="p.propertyTypeErrors.value.year_built">
        <UInput
          :model-value="p.form.stay_year_built"
          type="number"
          min="1"
          step="1"
          :disabled="p.saving.value"
          :aria-label="$t('cms.year_built')"
          size="xl"
          class="w-full"
          @update:model-value="p.form.stay_year_built = $event == null ? '' : String($event)"
        />
      </UFormField>

      <UFormField
        :help="$t('cms.the_amount_of_indoor_space_that_s_available_to_guests')"
        :error="p.propertyTypeErrors.value.property_size || p.propertyTypeErrors.value.property_size_unit"
      >
        <label for="stay-property-size" class="mb-2 block text-sm font-medium text-highlighted">{{ $t('cms.property_size') }}</label>
        <UFieldGroup class="w-full">
          <UInput
            id="stay-property-size"
            :model-value="p.form.stay_property_size"
            type="number"
            step="any"
            :disabled="p.saving.value"
            :aria-label="$t('cms.property_size')"
            size="xl"
            class="min-w-0 flex-1"
            @update:model-value="p.form.stay_property_size = $event == null ? '' : String($event)"
          />
          <USelect
            id="stay-property-size-unit"
            v-model="selectedSizeUnit"
            :items="sizeUnitItems"
            :disabled="p.saving.value"
            :placeholder="$t('cms.unit')"
            :aria-label="$t('cms.size_unit')"
            size="xl"
            class="w-48 shrink-0"
          />
        </UFieldGroup>
        <UButton
          v-if="p.form.stay_property_size || p.form.stay_property_size_unit"
          :label="$t('cms.clear_property_size')"
          color="neutral"
          variant="link"
          :disabled="p.saving.value"
          class="mt-2 px-0"
          @click="clearSize"
        />
      </UFormField>

      <UButton
        v-if="optionalDetailsSet"
        :label="$t('cms.clear_optional_details')"
        color="neutral"
        variant="link"
        :disabled="p.saving.value"
        class="px-0"
        @click="clearOptionalDetails"
      />
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import {
  stayListingTypes,
  stayPropertySizeUnits,
  stayPropertyTypes,
  stayPropertyTypeGroups,
  type StayListingType,
  type StayPropertySizeUnit,
  type StayPropertyType,
  type StayPropertyTypeGroup,
} from '~/shared/stay-listing'
const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
onBeforeRouteLeave(() => p.revert())

const groupItems = computed(() => (Object.entries(stayPropertyTypeGroups(registryLocale.value)).map(([value, group]) => ({ value, label: group.label }))))
const listingItems = computed(() => (Object.entries(stayListingTypes(registryLocale.value)).map(([value, listing]) => ({ value, label: listing.label }))))
const sizeUnitItems = computed(() => (Object.entries(stayPropertySizeUnits(registryLocale.value)).map(([value, unit]) => ({ value, label: unit.label }))))
const selectedGroup = computed({
  get: () => p.form.stay_property_type_group ?? undefined,
  set: (value: string | undefined) => {
    const group = (value || null) as StayPropertyTypeGroup | null
    p.form.stay_property_type_group = group
    if (!group || p.form.stay_property_type && !(stayPropertyTypeGroups(registryLocale.value)[group].types as readonly string[]).includes(p.form.stay_property_type)) p.form.stay_property_type = null
  },
})
const typeItems = computed(() => p.form.stay_property_type_group
  ? stayPropertyTypeGroups(registryLocale.value)[p.form.stay_property_type_group].types.map(value => ({ value, label: stayPropertyTypes(registryLocale.value)[value].label }))
  : [])
const selectedType = computed({
  get: () => p.form.stay_property_type ?? undefined,
  set: (value: string | undefined) => { p.form.stay_property_type = (value || null) as StayPropertyType | null },
})
const selectedListingType = computed({
  get: () => p.form.stay_listing_type ?? undefined,
  set: (value: string | undefined) => { p.form.stay_listing_type = (value || null) as StayListingType | null },
})
const selectedSizeUnit = computed({
  get: () => p.form.stay_property_size_unit ?? undefined,
  set: (value: string | undefined) => { p.form.stay_property_size_unit = (value || null) as StayPropertySizeUnit | null },
})
const typeDescription = computed(() => p.form.stay_property_type ? stayPropertyTypes(registryLocale.value)[p.form.stay_property_type].description : undefined)
const listingDescription = computed(() => p.form.stay_listing_type ? stayListingTypes(registryLocale.value)[p.form.stay_listing_type].description : undefined)
const listingFloorMax = computed(() => {
  const total = Number(p.form.stay_total_floors)
  return p.form.stay_total_floors.trim() && Number.isSafeInteger(total) && total > 0 ? total : undefined
})
const optionalDetailsSet = computed(() => Boolean(p.form.stay_listing_type || p.form.stay_total_floors || p.form.stay_listing_floor || p.form.stay_year_built || p.form.stay_property_size || p.form.stay_property_size_unit))

function clearPropertyType() {
  p.form.stay_property_type_group = null
  p.form.stay_property_type = null
}
function clearSize() {
  p.form.stay_property_size = ''
  p.form.stay_property_size_unit = null
}
function clearOptionalDetails() {
  p.form.stay_listing_type = null
  p.form.stay_total_floors = ''
  p.form.stay_listing_floor = ''
  p.form.stay_year_built = ''
  clearSize()
}
</script>
