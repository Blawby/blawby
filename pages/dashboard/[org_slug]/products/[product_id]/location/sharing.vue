<template>
  <DashboardLeafPanel
    id="location-sharing"
    :title="$t('cms.location_sharing')"
    :lead="sharedLead"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value && !(navigationError && !editor.dirty.value)"
    :error="[p.loadError.value, editor.editorError.value, navigationError].filter(Boolean).join(' ')"
    desktop-cancel
    @cancel="editor.revert"
    @save="save"
  >
    <UAlert v-if="editor.error.value" class="mb-6" color="error" variant="soft" :description="editor.error.value" />
    <template v-if="preview">
      <div class="flex items-start justify-between gap-6">
        <div>
          <h2 class="text-base font-semibold">{{ $t('cms.show_your_home_s_specific_location') }}</h2>
          <p id="location-sharing-description" class="mt-3 text-sm leading-6 text-muted">{{ $t('cms.show_a_precise_pin_on_your_public_map_your_street_address_stays') }}</p>
        </div>
        <USwitch v-model="specificLocation" :aria-label="$t('cms.show_your_home_s_specific_location')" aria-describedby="location-sharing-description" :disabled="editor.saving.value" class="mt-1 shrink-0" />
      </div>
      <figure class="mt-8 overflow-hidden rounded-xl border border-default">
        <iframe v-if="preview.map_embed_url" :src="preview.map_embed_url" :title="preview.public_area?.approximate ? $t('cms.general_location_preview') : $t('cms.specific_location_preview')" class="h-72 w-full" referrerpolicy="strict-origin-when-cross-origin" />
        <p v-else class="p-6 text-sm text-muted">{{ $t('cms.add_an_address_or_map_pin_to_preview_the_location_guests_will') }}</p>
        <figcaption class="border-t border-default px-4 py-4 text-sm text-muted">{{ specificLocation && !preview.public_area?.center ? $t('cms.add_a_map_pin_to_show_your_home_s_specific_location_until') : preview.public_area?.approximate ? $t('cms.your_listing_shows_the_approximate_area_your_exact_pin_and_street_address') : $t('cms.your_listing_shows_a_precise_pin_your_street_address_stays_private') }}</figcaption>
      </figure>
    </template>
    <DashboardContentLoading v-else-if="!editor.error.value && !p.loadError.value" :label="$t('cms.loading_location')" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { useLocationEditor } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'
import { projectPublicLocation } from '~/shared/location-sharing'
import { parseStayMapSharing } from '~/shared/stay-listing'
import { isNavigationFailure } from 'vue-router'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const locationId = computed(() => p.product.value?.stay?.location_id ?? null)
const editor = await useLocationEditor(p.organizationId, locationId, 'stay-map-sharing')
const navigationError = ref('')
const sharedLead = computed(() => editor.location.value ? `Every place to stay at ${editor.location.value.title} uses this setting.` : undefined)
const specificLocation = computed({
  get: () => editor.detailsForm.stay_map_sharing === 'specific',
  set: (value: boolean) => { if (!editor.saving.value) editor.detailsForm.stay_map_sharing = value ? 'specific' : 'general' },
})
const preview = computed(() => editor.location.value && editor.detailsForm.stay_map_sharing !== null
  ? projectPublicLocation(editor.location.value, { is_stay_location: 1, stay_map_sharing: parseStayMapSharing(editor.detailsForm.stay_map_sharing) }) : null)

async function save() {
  if ((!navigationError.value || editor.dirty.value) && await editor.save() !== true) return
  navigationError.value = ''
  if (!level.to.value) return
  try {
    const result = await navigateTo(level.to.value)
    if (isNavigationFailure(result)) throw result
  } catch (error) {
    navigationError.value = getErrorMessage(error, t('cms.the_setting_was_saved_but_the_editor_could_not_be_closed'))
  }
}

watchEffect(() => {
  if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showNotFound()
})
</script>
