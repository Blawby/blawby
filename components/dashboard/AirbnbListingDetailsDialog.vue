<template>
  <!--
    A listing Airbnb left details out of: the host fills them in here, and the
    checklist sends them with the listing when its sync starts. Nothing is
    saved until then.
  -->
  <DashboardListItemDialog :title="listing.title" :save-label="$t('cms.done')" :save-disabled="!complete" @update:open="open => { if (!open) emit('close', null) }" @save="done">
    <div class="space-y-1 text-sm text-muted">
      <p v-if="listing.subtitle">{{ listing.subtitle }}</p>
      <p>{{ $t('cms.value_1_guests_value_2_value_3_night', { value_1: details.max_guests, value_2: details.nightly_rate, value_3: details.currency }) }}</p>
    </div>
    <p class="text-sm text-muted">{{ $t('cms.airbnb_didn_t_include_these_details_add_them_once_they_re_saved') }}</p>

    <section v-for="group in groups" :key="group.title" class="space-y-4">
      <h3 class="text-base font-semibold text-highlighted">{{ group.title }}</h3>
      <UFormField v-for="field in group.fields" :key="field" :label="DETAIL_FIELD_TITLES[field]">
        <USelectMenu v-if="field === 'timezone'" v-model="values.timezone" :items="timezones" value-key="value" :placeholder="$t('cms.choose')" class="w-full" />
        <template v-else-if="field === 'assigned_member_id'">
          <p v-if="membersError" role="alert" class="text-sm text-error">{{ getErrorMessage(membersError, $t('cms.team_members_could_not_be_loaded')) }}</p>
          <USelect v-else v-model="values.assigned_member_id" :items="memberItems" :loading="!members" :placeholder="members ? $t('cms.choose_a_team_member') : $t('cms.loading_team_members')" class="w-full" />
        </template>
        <UInput v-else v-model="values[field]" :type="field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'" :autocapitalize="field === 'email' ? 'none' : field === 'country' ? 'characters' : 'words'" class="w-full" />
      </UFormField>
    </section>

    <section class="space-y-2">
      <h3 class="text-base font-semibold text-highlighted">{{ $t('cms.check_in_and_checkout') }}</h3>
      <template v-if="stayTimes">
        <p class="text-base text-highlighted">{{ stayTimes }}</p>
        <p class="text-sm text-muted">{{ $t('cms.from_airbnb_change_them_on_airbnb_and_they_ll_follow') }}</p>
      </template>
      <UAlert v-else color="warning" variant="soft" icon="i-lucide-circle-alert" :description="$t('cms.airbnb_has_not_provided_all_arrival_and_departure_times_they_will_stay')" />
    </section>
  </DashboardListItemDialog>
</template>

<script setup lang="ts">
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import { DETAIL_FIELD_TITLES, type DetailField } from '~/shared/airbnb-import'
import { TIMEZONE_OPTIONS, timezoneLabel } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


/** GET …/airbnb/listings/:listingId, the part the form reads. */
export interface AirbnbListingDetails {
  currency: string
  max_guests: number
  nightly_rate: string
  missing_fields: DetailField[]
  check_in_time: string | null
  check_in_end_time: string | null
  check_out_time: string | null
}

const props = defineProps<{
  listing: { title: string; subtitle: string | null }
  details: AirbnbListingDetails
  /** What the host entered before, when they come back to change it. */
  entered: Record<string, string>
}>()

/*
  Opened through useOverlay: resolves with the values entered, keyed by
  missing field, or null when the host closes without finishing.
*/
const emit = defineEmits<{ close: [values: Record<string, string> | null] }>()

// The overlay keeps one dialog mounted across opens, so the form is rebuilt for each listing it is given.
const values = ref<Record<string, string>>({})
watch(() => [props.details, props.entered] as const, ([details, entered]) => {
  values.value = Object.fromEntries(details.missing_fields.map(field => [field, entered[field] ?? '']))
}, { immediate: true })

const LOCATION_FIELDS: DetailField[] = ['country', 'state', 'city', 'address', 'zipCode', 'timezone']
const CONTACT_FIELDS: DetailField[] = ['email', 'phone']
const TEAM_FIELDS: DetailField[] = ['assigned_member_id']
const groups = computed(() => [
  { get title() { return t('cms.location') }, fields: LOCATION_FIELDS.filter(field => props.details.missing_fields.includes(field)) },
  { get title() { return t('cms.contact') }, fields: CONTACT_FIELDS.filter(field => props.details.missing_fields.includes(field)) },
  { get title() { return t('cms.team') }, fields: TEAM_FIELDS.filter(field => props.details.missing_fields.includes(field)) },
].filter(group => group.fields.length))

// Airbnb never says who looks after a home, so the host names the member from the business's team.
const organizationId = useDashboardOrganizationId()
const { data: members, error: membersError } = useMemberSchedulingList(() => props.details.missing_fields.includes('assigned_member_id') ? organizationId : null, true)
const memberItems = computed(() => (members.value?.members ?? []).map(member => ({ label: member.name, value: member.id })))

const timezones = TIMEZONE_OPTIONS.map(zone => ({ value: zone, label: timezoneLabel(zone) }))

/** Airbnb's times as the home will have them, or null when Airbnb is missing one. */
const stayTimes = computed(() => {
  const { check_in_time, check_in_end_time, check_out_time } = props.details
  if (!check_in_time || !check_out_time) return null
  return `Check-in ${check_in_time}${check_in_end_time ? `–${check_in_end_time}` : ' onwards'} · Checkout ${check_out_time}`
})

const complete = computed(() => props.details.missing_fields.every(field => values.value[field]?.trim()))

function done() {
  emit('close', Object.fromEntries(props.details.missing_fields.map(field => [field, values.value[field]!.trim()])))
}
</script>
