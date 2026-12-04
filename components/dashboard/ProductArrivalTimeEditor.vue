<template>
  <DashboardLeafPanel
    id="product-arrival-time"
    :title="$t('cms.check_in_checkout')"
    desktop-cancel
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value || !checkInValid || !checkInEndValid || !checkOutValid"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert('arrival-time')"
    @save="p.save(level.to.value ?? undefined, 'arrival-time')"
  >
    <div v-if="p.product.value && !p.loadError.value" class="space-y-8">
      <fieldset class="space-y-4">
        <legend class="text-base font-medium text-highlighted">{{ $t('cms.check_in_window') }}</legend>
        <UFormField :label="$t('cms.start_time')" :error="checkInValid ? undefined : $t('cms.choose_a_check_in_start_time')">
          <UInput v-model="p.form.check_in_time" type="time" :disabled="p.saving.value" class="w-full" />
        </UFormField>
        <UFormField :label="$t('cms.end_time')" :error="checkInEndValid ? undefined : $t('cms.choose_an_end_time_other_than_the_start_or_flexible')">
          <StayCheckInEndSelect v-model="p.form.check_in_end_time" :disabled="p.saving.value" />
        </UFormField>
      </fieldset>
      <fieldset class="space-y-4">
        <legend class="text-base font-medium text-highlighted">{{ $t('cms.checkout') }}</legend>
        <UFormField :label="$t('cms.time')" :error="checkOutValid ? undefined : $t('cms.choose_a_checkout_time')">
          <UInput v-model="p.form.check_out_time" type="time" :disabled="p.saving.value" class="w-full" />
        </UFormField>
      </fieldset>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import StayCheckInEndSelect from '~/components/dashboard/StayCheckInEndSelect.vue'
import { MINUTE_TIME_PATTERN } from '~/utils/timezone'
const { t } = useI18n()


const p = inject(productEditorKey)!
const level = useRouteLevel()
const checkInValid = computed(() => (p.form.check_in_time === '' || MINUTE_TIME_PATTERN.test(p.form.check_in_time)))
const checkInEndValid = computed(() => p.form.check_in_end_time === '' || (MINUTE_TIME_PATTERN.test(p.form.check_in_end_time) && p.form.check_in_end_time !== p.form.check_in_time))
const checkOutValid = computed(() => (p.form.check_out_time === '' || MINUTE_TIME_PATTERN.test(p.form.check_out_time)))
watchEffect(() => {
  if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
onBeforeRouteLeave(() => p.revert('arrival-time'))
</script>
