<template>
  <div v-if="document.cards?.length" class="flex flex-wrap gap-(--document-gap)">
    <template v-for="card in document.cards" :key="card.id">
      <DashboardSurface v-if="card.card_style !== 'banner' && card.card_style !== 'offer'" :presentation="document.presentation"
        as="div" class="relative flex min-w-min max-w-full flex-1 flex-col gap-(--document-gap)"
        :style="{ minHeight: `${document.presentation.card_height}px`, flexBasis: `${document.presentation.minimum_card_width}px` }"
        :data-testid="`dashboard-menu-${card.id}`">
        <NuxtLink v-if="card.to" :to="card.to" prefetch-on="interaction"
          class="dashboard-document-card-label font-semibold after:absolute after:inset-0 after:rounded-2xl">{{ card.label }}</NuxtLink>
        <p v-else class="dashboard-document-card-label font-semibold">{{ card.label }}</p>
        <p v-if="card.summary" class="dashboard-document-card-summary text-muted">{{ card.summary }}</p>
        <p v-if="card.value" class="dashboard-document-card-value mt-auto font-semibold tracking-tight text-highlighted">{{ card.value }}</p>
        <span v-if="card.photos?.length && document.card_image_size" class="mt-auto flex items-center"
          :style="{ '--document-card-image-size': `${document.card_image_size}px` }">
          <img v-for="(photo, index) in card.photos.slice(0, 3)" :key="`${photo}:${index}`" :src="photo" alt=""
            class="size-(--document-card-image-size) rounded-xl border-2 border-elevated object-cover" :class="index ? '-ml-3' : ''">
          <span v-if="card.photos.length > 3"
            class="-ml-3 flex size-(--document-card-image-size) items-center justify-center rounded-xl border-2 border-elevated bg-default text-sm font-semibold text-highlighted">+{{ card.photos.length - 3 }}</span>
        </span>
        <div v-else-if="card.chart" class="mt-auto flex items-end" aria-hidden="true"
          :style="{ height: `${card.chart.height}px`, gap: `${card.chart.gap}px` }">
          <div v-for="(bar, index) in card.chart.bars" :key="index" class="flex min-w-0 flex-1 flex-col-reverse overflow-hidden rounded-t-sm"
            :style="{ height: `${bar.height}%` }">
            <div v-for="(segment, part) in bar.segments" :key="part" class="dashboard-document-chart-segment w-full shrink-0"
              :style="{ height: `${segment.height}%`, '--chart-light': segment.light, '--chart-dark': segment.dark }" />
          </div>
        </div>
        <img v-else-if="card.image && document.card_image_size" :src="card.image" alt=""
          :width="document.card_image_size" :height="document.card_image_size" decoding="async"
          class="mt-auto" :class="card.image_fit === 'contain' ? 'object-contain' : 'object-cover'">
        <UIcon v-else-if="card.icon && !card.value" :name="card.icon" class="mt-auto size-7 text-muted" />
      </DashboardSurface>
      <component :is="card.dialog ? 'button' : NuxtLink" v-else
        v-bind="card.dialog ? { type: 'button', 'aria-haspopup': 'dialog' } : { to: card.to }"
        class="flex w-full items-center gap-(--document-gap) rounded-2xl bg-elevated p-5 text-left text-highlighted transition-colors hover:bg-accented focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-highlighted"
        :data-testid="card.dialog ? `offer-${card.id}` : `dashboard-menu-${card.id}`"
        @click="card.dialog && (openedCard = openedCard === card.id ? null : card.id)">
        <img v-if="card.image" :src="card.image" alt="" :width="card.image_size" :height="card.image_size" class="shrink-0 object-contain" decoding="async">
        <span class="min-w-0 flex-1">
          <span class="dashboard-document-card-label block font-semibold">{{ card.label }}</span>
          <span v-if="card.summary" class="dashboard-document-card-summary block text-muted">{{ card.summary }}</span>
        </span>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" aria-hidden="true" />
      </component>
      <UModal v-if="card.dialog" :open="openedCard === card.id" :title="card.dialog.title" :ui="{ content: 'max-w-lg' }"
        @update:open="open => { if (!open && openedCard === card.id) openedCard = null }">
        <template #body>
          <img v-if="card.image" :src="card.image" alt="" :width="card.image_size" :height="card.image_size" class="object-contain" decoding="async">
          <ol class="mt-6 space-y-(--document-gap)">
            <li v-for="step in card.dialog.steps" :key="step.label" class="flex items-start gap-(--document-gap)">
              <UIcon :name="step.icon" aria-hidden="true" class="size-6 shrink-0" />
              <div>
                <p class="font-semibold">{{ step.label }}</p>
                <p class="dashboard-document-card-summary text-muted">{{ step.detail }}</p>
              </div>
            </li>
          </ol>
        </template>
        <template #footer>
          <div class="w-full space-y-3">
            <UButton :label="card.dialog.action.label" :to="card.dialog.action.to" size="xl" block @click="openedCard = null" />
            <p class="dashboard-document-card-summary text-center text-muted">{{ card.dialog.price_line }}</p>
          </div>
        </template>
      </UModal>
    </template>
  </div>
  <div v-if="document.install_prompt && canInstall" class="flex items-center gap-(--document-gap) rounded-2xl bg-elevated p-5" data-testid="pwa-install-banner">
    <img :src="document.install_prompt.image" alt="" :width="document.install_prompt.image_size" :height="document.install_prompt.image_size" class="shrink-0 object-contain" decoding="async">
    <div class="min-w-0 flex-1">
      <p class="dashboard-document-card-label font-semibold">{{ document.install_prompt.label }}</p>
      <p class="dashboard-document-card-summary text-muted">{{ document.install_prompt.detail }}</p>
    </div>
    <UButton :label="document.install_prompt.button_label" data-testid="pwa-install-button" @click="promptInstall" />
  </div>
</template>

<script setup lang="ts">
import { NuxtLink } from '#components'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

defineProps<{ document: CatalogScreenDocument }>()
const openedCard = ref<string | null>(null)
const { canInstall, promptInstall } = usePwaInstall()
</script>

<style>
.dashboard-document-card-value { font-size: var(--document-value-size); }
.dashboard-document-chart-segment { background: var(--chart-light); }
.dark .dashboard-document-chart-segment { background: var(--chart-dark); }
</style>
