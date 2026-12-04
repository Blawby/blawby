<template>
  <DashboardLeafPanel
    id="product-stay-availability"
    :title="$t('cms.availability')"
    :lead="$t('cms.set_the_listing_s_default_minimum_stay')"
    desktop-cancel
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.save"
  >
    <div v-if="p.product.value && !p.loadError.value" class="flex items-center justify-between gap-8 py-6">
      <label for="stay-minimum-nights" class="text-lg text-highlighted">{{ $t('cms.default_minimum_nights') }}</label>
      <UInputNumber
        id="stay-minimum-nights"
        :model-value="p.form.min_nights.trim() ? Number(p.form.min_nights) : undefined"
        :min="1"
        :max="MAX_STAY_NIGHTS"
        :step="1"
        :disabled="p.saving.value"
        :increment="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
        :decrement="{ color: 'neutral', variant: 'outline', class: 'rounded-full' }"
        variant="none"
        class="w-36"
        :aria-label="$t('cms.minimum_nights')"
        aria-required="true"
        @update:model-value="p.form.min_nights = $event == null ? '' : String($event)"
      />
    </div>
    <p v-if="p.product.value && !p.loadError.value" class="text-sm text-muted">{{ $t('cms.date_specific_minimums_take_precedence_over_this_default') }}</p>
    <UButton
      v-if="p.product.value && !p.loadError.value"
      :to="{ name: 'dashboard-org_slug-calendar', params: { org_slug: String(route.params.org_slug) }, query: { product_id: p.product.value.id } }"
      :label="$t('cms.open_nightly_calendar')"
      icon="i-lucide-calendar-days"
      color="neutral"
      variant="outline"
      class="mt-6"
    />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { MAX_STAY_NIGHTS } from '~/shared/bookings'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const route = useRoute()
onBeforeRouteLeave(() => p.revert())
</script>
