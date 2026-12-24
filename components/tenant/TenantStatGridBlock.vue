<template>
  <section v-if="statistics.length" class="relative isolate bg-elevated py-16" data-parity-section="impact">
    <TenantBlockBackground :block="block" />
    <!-- A video beside the figures: the video on one side, the words and figures two by two on the other. -->
    <div v-if="videoUrl" class="tenant-container grid items-center gap-12 lg:grid-cols-2">
      <ContentVideoEmbed :url="videoUrl" :title="videoTitle || title" :playback="block.data.video_playback" class="overflow-hidden rounded-2xl shadow-lg" />
      <div>
        <p v-if="label" class="tenant-kicker mb-4">{{ label }}</p>
        <h2 v-if="title" class="tenant-display mb-6 text-3xl font-bold text-highlighted sm:text-4xl">{{ title }}</h2>
        <p v-if="description" class="text-lg leading-8 text-muted">{{ description }}</p>
        <dl class="mt-10 grid grid-cols-2 gap-x-8 gap-y-10">
          <div v-for="statistic in statistics" :key="statistic.label" class="border-l border-default pl-6">
            <dt class="text-sm text-muted">{{ statistic.label }}</dt>
            <dd class="order-first text-3xl font-semibold tracking-tight text-highlighted">{{ statistic.value }}</dd>
          </div>
        </dl>
      </div>
    </div>

    <div v-else class="tenant-container">
      <div class="mx-auto max-w-4xl">
        <div class="mb-12 text-center">
          <p v-if="label" class="tenant-kicker mb-4">{{ label }}</p>
          <h2 v-if="title" class="tenant-display mb-6 text-3xl font-bold text-highlighted sm:text-4xl">{{ title }}</h2>
          <p v-if="description" class="mb-4 text-lg leading-8 text-muted">{{ description }}</p>
        </div>
        <div class="grid rounded-xl border border-default bg-muted/40 shadow-sm sm:gap-8 sm:px-8 sm:py-8" :class="columns">
          <div v-for="statistic in statistics" :key="statistic.label" class="p-6 text-center sm:p-8">
            <p class="text-5xl font-bold text-primary">{{ statistic.value }}</p>
            <p class="mt-2 text-sm font-medium text-muted">{{ statistic.label }}</p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import ContentVideoEmbed from '~/components/content/ContentVideoEmbed.vue'
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockText, blockTextOrNull, blockRecords } from '~/utils/tenant-page-block-data'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage }>()

const title = computed(() => blockText(props.block.data.title))
const label = computed(() => blockTextOrNull(props.block.data.label))
const description = computed(() => blockTextOrNull(props.block.data.description))
const videoUrl = computed(() => blockTextOrNull(props.block.data.video_url))
const videoTitle = computed(() => blockTextOrNull(props.block.data.video_title))
const statistics = computed(() => blockRecords(props.block.data.items)
  .map(item => ({ value: blockText(item.value), label: blockText(item.title) }))
  .filter(stat => stat.value && stat.label))
// Figures fill whole rows: four sit two by two or four across, never three and one.
const columns = computed(() => {
  const count = statistics.value.length
  if (count === 1) return 'sm:grid-cols-1'
  if (count === 2) return 'sm:grid-cols-2'
  if (count === 4) return 'sm:grid-cols-2 lg:grid-cols-4'
  return 'sm:grid-cols-3'
})
</script>
