<template>
  <UCard>
    <h1 class="text-xl font-semibold">{{ text(report ? `condition_${report.kind}` : 'condition_summary') }}</h1>
    <p v-if="error" class="mt-4" role="alert">{{ text('condition_link_unavailable') }}</p>
    <p v-else-if="pending" class="mt-4" role="status">{{ text('loading') }}</p>
    <p v-else-if="!report?.report" class="mt-4 text-muted">{{ text('condition_report_preparing') }}</p>
    <template v-else>
      <section v-for="room in report.report.rooms" :key="room.id" class="mt-6">
        <h2 class="text-lg font-semibold">{{ roomName(room) }}</h2>
        <ul class="mt-2 divide-y divide-default">
          <li v-for="item in report.report.items.filter(item => item.room === room.id)" :key="item.item" class="py-3">
            <div class="flex flex-wrap justify-between gap-x-4">
              <span class="font-medium">{{ item.name ?? text(`condition_item_${item.item}`) }}</span>
              <span>{{ text(`condition_rating_${item.rating}`) }}</span>
            </div>
            <p v-if="item.note" class="mt-1 whitespace-pre-wrap break-words text-muted">{{ item.note }}</p>
            <p v-if="item.cost_minor !== null && isCurrencyCode(report.currency)" class="mt-1 text-muted">{{ text('condition_cost') }} · {{ formatMinorAmount(item.cost_minor, report.currency, locale) }}</p>
            <div v-if="item.photos.length" class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <a v-for="(photo, index) in item.photos" :key="photo" :href="photo" target="_blank" rel="noreferrer">
                <img :src="photo" :alt="text('condition_photo_number', { value_1: index + 1 })" class="aspect-square w-full rounded-md object-cover" loading="lazy">
              </a>
            </div>
          </li>
        </ul>
      </section>
      <p v-if="report.acknowledged_at" class="mt-6 font-medium" role="status">{{ text('condition_acknowledged') }}</p>
      <template v-else>
        <p v-if="failed" class="mt-6" role="alert">{{ text('condition_acknowledgement_failed') }}</p>
        <UButton class="mt-6" size="lg" :loading="sending" @click="acknowledge">{{ text('condition_acknowledge') }}</UButton>
      </template>
    </template>
  </UCard>
</template>

<script setup lang="ts">
import type { readTenantConditionReport } from '~/server/domain/condition-report-invitations'
import type { ConditionRoom } from '~/server/domain/condition-reports'
import { platformText } from '~/shared/platform-locales'
import { stayPhotoRoomTypes } from '~/shared/stay-photos'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'

definePageMeta({ layout: 'access', auth: false })
useSeoMeta({ robots: 'noindex, nofollow', referrer: 'no-referrer' })
useResponseHeader('Cache-Control').value = 'private, no-store'
const route = useRoute()
const { locale } = useI18n()
const text = (key: string, values?: Record<string, string | number>) => platformText(locale.value, `cms.${key}`, values)
const roomName = (room: ConditionRoom) => {
  const name = stayPhotoRoomTypes(locale.value)[room.type].label
  return room.count > 1 ? `${name} ${room.number}` : name
}
const token = String(route.params.token)
const endpoint = `/api/condition-report/${encodeURIComponent(token)}`
const requestEvent = useRequestEvent()
type Report = Awaited<ReturnType<typeof readTenantConditionReport>>
const fetchReport = $fetch as unknown as (path: string, options?: { method: 'POST'; body: { acknowledge: true } }) => Promise<Report>
const { data: report, pending, error } = await useAsyncData<Report>(endpoint, async () => {
  if (import.meta.server) {
    const [{ cloudflareEnv }, { readTenantConditionReport }] = await Promise.all([
      import('~/server/utils/api-response'),
      import('~/server/domain/condition-report-invitations'),
    ])
    return readTenantConditionReport(cloudflareEnv(requestEvent!), token)
  }
  return fetchReport(endpoint)
})
const sending = ref(false)
const failed = ref(false)
async function acknowledge() {
  sending.value = true
  failed.value = false
  try {
    report.value = await fetchReport(endpoint, { method: 'POST', body: { acknowledge: true } })
  } catch {
    failed.value = true
  } finally {
    sending.value = false
  }
}
</script>
