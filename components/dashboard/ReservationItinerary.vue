<template>
  <DashboardListItemDialog
    v-model:open="open"
    :title="$t('cms.get_a_pdf_for_visa_purposes')"
    :save-label="$t('cms.print_or_save_as_pdf')"
    :save-disabled="!!nameError"
    :saving="preparing"
    :error="printError"
    @save="printItinerary"
  >
    <UFormField :label="$t('cms.who_s_coming_60ab32')" :error="nameError" :hint="$t('cms.optional')" class="w-full">
      <UTextarea v-model="guestNames" :placeholder="$t('cms.one_full_name_per_line')" :rows="3" autoresize class="w-full" />
    </UFormField>
    <UFormField :label="$t('cms.itinerary_language')" class="w-full">
      <USelect v-model="documentLocale" :items="languages" class="w-full" />
    </UFormField>
  </DashboardListItemDialog>

  <Teleport v-if="open" to="body">
    <article class="reservation-itinerary-paper" :lang="labelLocale" data-testid="reservation-itinerary-paper">
      <header>
        <h1>{{ labels.title }}</h1>
        <p>{{ itinerary.organizationName }}</p>
      </header>
      <img v-if="itinerary.photoUrl" ref="cover" class="reservation-itinerary-cover" :src="itinerary.photoUrl" :alt="itinerary.title">
      <h2>{{ itinerary.title }}</h2>
      <p v-if="itinerary.address">{{ itinerary.address }}</p>
      <dl>
        <div v-for="row in facts" :key="row.label">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </div>
      </dl>
      <section v-if="itinerary.houseManual">
        <h3>{{ labels.houseManual }}</h3>
        <p class="reservation-itinerary-manual">{{ itinerary.houseManual }}</p>
      </section>
      <section v-if="itinerary.houseRules?.length">
        <h3>{{ labels.houseRules }}</h3>
        <ul>
          <li v-for="rule in itinerary.houseRules" :key="rule">{{ rule }}</li>
        </ul>
      </section>
    </article>
  </Teleport>
</template>

<script lang="ts">
export type ReservationItineraryDetails = {
  title: string
  organizationName: string
  address: string | null
  photoUrl: string | null
  hostName: string | null
  partySize: number
  paid: Array<{ amount: number; currency: string }>
  schedule:
    | { unit: 'nights'; checkInDate: string; checkOutDate: string; checkInTime: string | null; checkOutTime: string | null }
    | { unit: 'slot'; startsAt: string; endsAt: string; timezone: string }
  houseManual?: string | null
  houseRules?: string[]
}
</script>

<script setup lang="ts">
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import { paymentMoney } from '~/shared/payment-display'
import { PLATFORM_LOCALES, loadPlatformLocale, platformText } from '~/shared/platform-locales'
import { getErrorMessage } from '~/utils/errors'
import { formatCalendarDate, formatTime, formatTimestamp } from '~/utils/timezone'
const { t } = useI18n()


const props = defineProps<{ itinerary: ReservationItineraryDetails; confirmationCode: string }>()
const open = defineModel<boolean>('open', { required: true })
const { locale } = useI18n()

const languages = PLATFORM_LOCALES.map(language => ({ label: language.label, value: language.locale }))
const documentLocale = ref(locale.value)
// The paper is drawn in the chosen language once its catalog has loaded, which printing waits for.
const labelLocale = ref(locale.value)
const labels = computed(() => {
  const text = (key: string) => platformText(labelLocale.value, key)
  return {
    title: text('cms.travel_itinerary'),
    confirmation: text('cms.confirmation_code'),
    checkIn: text('cms.check_in'),
    checkout: text('cms.checkout'),
    starts: text('cms.starts'),
    ends: text('cms.ends'),
    guests: text('cms.guests'),
    names: text('cms_metadata.itinerary.guest_names'),
    hostedBy: text('cms_metadata.itinerary.hosted_by'),
    paid: text('cms.amount_paid'),
    houseManual: text('cms.house_manual'),
    houseRules: text('cms.house_rules'),
  }
})
const guestNames = ref('')
const names = computed(() => guestNames.value.split('\n').map(name => name.trim()).filter(Boolean))
const nameError = computed(() => {
  if (names.value.length > props.itinerary.partySize) return t('cms.enter_up_to_value_1_names_for_this_reservation', { value_1: props.itinerary.partySize })
  if (names.value.some(name => name.length > 160)) return t('cms.each_name_must_be_160_characters_or_fewer')
  return undefined
})
const cover = ref<HTMLImageElement | null>(null)
const preparing = ref(false)
const printError = ref<string | null>(null)
watch(open, visible => {
  if (!visible) {
    guestNames.value = ''
    printError.value = null
  }
})

const facts = computed(() => {
  const { schedule, hostName, paid, partySize } = props.itinerary
  const copy = labels.value
  const language = documentLocale.value
  const localizedDay = (date: string, time: string | null) => {
    const day = formatCalendarDate(date, language, { dateStyle: 'long' })
    return time ? `${day} · ${formatTime(time, language)}` : day
  }
  const timeRows = schedule.unit === 'nights'
    ? [
        { label: copy.checkIn, value: localizedDay(schedule.checkInDate, schedule.checkInTime) },
        { label: copy.checkout, value: localizedDay(schedule.checkOutDate, schedule.checkOutTime) },
      ]
    : [
        { label: copy.starts, value: formatTimestamp(schedule.startsAt, language, schedule.timezone, { dateStyle: 'long', timeStyle: 'short' }) },
        { label: copy.ends, value: formatTimestamp(schedule.endsAt, language, schedule.timezone, { dateStyle: 'long', timeStyle: 'short' }) },
      ]
  return [
    { label: copy.confirmation, value: props.confirmationCode },
    ...timeRows,
    { label: copy.guests, value: new Intl.NumberFormat(language).format(partySize) },
    ...(names.value.length ? [{ label: copy.names, value: names.value.join(', ') }] : []),
    ...(hostName ? [{ label: copy.hostedBy, value: hostName }] : []),
    ...(paid.length ? [{ label: copy.paid, value: paid.map(({ amount, currency }) => paymentMoney(amount, currency, language)).join(' · ') }] : []),
  ]
})

async function printItinerary() {
  if (nameError.value || preparing.value) return
  preparing.value = true
  printError.value = null
  try {
    await loadPlatformLocale(documentLocale.value)
    labelLocale.value = documentLocale.value
    await nextTick()
    await cover.value?.decode()
    await document.fonts.ready
    if (open.value) window.print()
  } catch (cause) {
    printError.value = getErrorMessage(cause, t('cms.the_itinerary_could_not_be_printed'))
  } finally {
    preparing.value = false
  }
}
</script>

<style>
.reservation-itinerary-paper {
  display: none;
}

@media print {
  @page reservation-itinerary {
    size: auto;
    margin: 16mm;
  }

  body:has(> .reservation-itinerary-paper) {
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
    background: white !important;
  }

  body:has(> .reservation-itinerary-paper) > :not(.reservation-itinerary-paper) {
    display: none !important;
  }

  .reservation-itinerary-paper {
    display: block;
    page: reservation-itinerary;
    color: #181818;
    font: 11pt/1.5 system-ui, sans-serif;
    overflow-wrap: anywhere;
  }

  .reservation-itinerary-paper header,
  .reservation-itinerary-paper dl {
    padding-bottom: 12pt;
    border-bottom: 1px solid #d0d0d0;
    margin-bottom: 16pt;
  }

  .reservation-itinerary-paper h1 {
    font-size: 23pt;
    font-weight: 700;
  }

  .reservation-itinerary-paper h2 {
    font-size: 15pt;
    font-weight: 650;
  }

  .reservation-itinerary-paper h3 {
    font-weight: 650;
    break-after: avoid;
  }

  .reservation-itinerary-cover {
    width: auto;
    max-width: 100%;
    max-height: 43mm;
    margin-bottom: 10pt;
    object-fit: contain;
  }

  .reservation-itinerary-paper dl {
    margin-top: 12pt;
  }

  .reservation-itinerary-paper dl div {
    display: grid;
    grid-template-columns: 36% 1fr;
    gap: 8pt;
    padding-block: 3pt;
    break-inside: avoid;
  }

  .reservation-itinerary-paper dt {
    font-weight: 600;
  }

  .reservation-itinerary-paper section + section {
    margin-top: 10pt;
  }

  .reservation-itinerary-paper ul {
    list-style: disc;
    padding-inline-start: 18pt;
  }

  .reservation-itinerary-manual {
    white-space: pre-wrap;
  }
}
</style>
