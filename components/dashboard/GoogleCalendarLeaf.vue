<template>
  <DashboardLeafPanel id="google-calendar" icon="i-logos-google-calendar" :title="$t('cms.google_calendar_sync')" :lead="integrationDefinition('google-calendar', registryLocale).purpose" :footer="false" :error="failure || connection.error.value || calendar?.last_error || ''">
    <!-- The sync is Business. A calendar connected under a lapsed plan can still be disconnected. -->
    <OfferCard v-if="!entitled && !connected" :offer="offer('calendar_sync', registryLocale)" />
    <template v-else>
      <IntegrationLeaf
        integration="google-calendar"
        :state="connected ? 'connected' : 'not_connected'"
        :connection="connected ? { name: through?.name || through?.email || calendar!.calendar_name, image: through?.image ?? null, connectedAt: calendar!.created_at, through, status: calendar!.status, lastError: calendar!.last_error } : null"
        :connecting="saving || connection.linking.value"
        :disconnecting="saving"
        @connect="connect"
        @disconnect="disconnect"
      >
        <template #connected>
          <EditorNavigationList :groups="[{ id: 'conflicts', label: $t('cms.check_for_conflicts'), items: conflictRows }, { id: 'bookings', label: $t('cms.add_bookings_to'), items: bookingRows }]" />
        </template>
      </IntegrationLeaf>
    </template>
    <p v-if="data?.cleanup_pending" class="mt-6 text-sm text-muted">{{ $t('cms.disconnecting') }}</p>
    <UButton v-if="calendar?.status === 'error' || data?.cleanup_pending || failure" class="mt-6" color="neutral" variant="soft" :loading="saving" @click="retry">{{ $t('cms.retry') }}</UButton>
  </DashboardLeafPanel>
</template>
<script setup lang="ts">
import IntegrationLeaf from './IntegrationLeaf.vue'
import OfferCard from './OfferCard.vue'
import EditorNavigationList, { type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import { integrationDefinition } from '~/shared/integrations'
import { offer } from '~/shared/offers'
import { integrationsKey } from '~/pages/dashboard/[org_slug]/integrations.vue'
import { INTEGRATION_SCOPES, type GoogleCalendarIntegration } from '~/shared/organization-settings'
const { t } = useI18n()

const route = useRoute()
// The Integrations summary names the Blawby user who linked the account; the leaf's own read does not.
const integrations = inject(integrationsKey, null)
const organizationId = useDashboardOrganizationId()
const dashboard = useDashboardOrganization()
const entitled = computed(() => dashboard.entitlements.value.calendar_sync === true)
const api = `/api/organizations/${organizationId}/integrations/google-calendar`
const connection = useIntegrationConnection('google', INTEGRATION_SCOPES['google-calendar'])
const failure = ref(''), saving = ref(false)
const isCalendarResponse = (value: unknown): value is {calendar:GoogleCalendarIntegration|null;cleanup_pending:boolean;coverage:{checking:number;members:number}|null} => {
 if (!isRecord(value) || typeof value.cleanup_pending !== 'boolean') return false
 if (value.coverage !== null && (!isRecord(value.coverage) || typeof value.coverage.checking !== 'number' || typeof value.coverage.members !== 'number')) return false
 const calendar = value.calendar
 return (calendar === null || (isRecord(calendar) && ['revision','account_id','calendar_id','calendar_name','created_at','updated_at'].every(field => typeof calendar[field] === 'string')
  && ['active','disabled','error'].includes(String(calendar.status)) && (calendar.last_error === null || typeof calendar.last_error === 'string')))
}
const { data, error, refresh } = await useAsyncData(`google-calendar:${organizationId}`, () => applicationFetch(api, { query: { coverage: '1' }, validate: isCalendarResponse }))
const calendar = computed(() => data.value?.calendar ?? null)
const connected = computed(() => calendar.value && calendar.value.status !== 'disabled')
// Who linked the calendar, from the summary only when it names the same linked account as the calendar read here.
const through = computed(() => {
  const summary = integrations?.summary.value?.google_calendar
  return summary && calendar.value && summary.account_id === calendar.value.account_id ? summary.connected_through : null
})
watch(error, value => { if(value) failure.value = getErrorMessage(value, t('cms.could_not_load_google_calendar')) }, {immediate:true})
const conflictRows = computed<EditorNavigationItem[]>(() => {
 const coverage = data.value?.coverage
 return [{
  id: 'members', icon: 'i-lucide-users',
  get label() { return coverage ? t('cms.value_1_of_value_2_team_members_checking_their_calendar', { value_1: coverage.checking, value_2: coverage.members }) : t('cms.team_members_checking_their_calendar') },
  get summary() { return t('cms.times_someone_is_busy_in_google_calendar_can_t_be_booked_with') },
 }]
})
const bookingRows = computed<EditorNavigationItem[]>(() => [{
  id: 'calendar', get label() { return calendar.value?.calendar_name ?? t('cms.blawby') }, icon: 'i-lucide-calendar-check',
  get summary() { return t('cms.every_booking_appears_here_with_the_guest_s_name_it_updates_when') },
  to: calendar.value ? `https://calendar.google.com/calendar/u/0/r?cid=${btoa(calendar.value.calendar_id).replace(/=+$/, '')}` : undefined,
}])
async function run(action:()=>Promise<void>) {
 saving.value=true; failure.value=''
 try { await action(); await refresh(); if(error.value)throw error.value; await refreshNuxtData(`dashboard-integrations:${String(route.params.org_slug)}`) }
 catch(cause){failure.value=getErrorMessage(cause,t('cms.google_calendar_could_not_be_updated'))}
 finally {saving.value=false}
}
async function finishConnection() {
 await run(async()=>{await applicationFetch(`${api}/connect`,{method:'POST',body:{account_id:connection.accountId.value},validate:isCalendarMutation}); await connection.clear()})
}
const isCalendarMutation = (value: unknown): value is {success:true} => isRecord(value) && value.success === true
async function connect(){await connection.connect({access_type:'offline',prompt:'consent select_account'})}
async function disconnect(){await run(async()=>{await applicationFetch(`${api}/disconnect`,{method:'POST',validate:isCalendarMutation})})}
async function retry(){if(connection.accountId.value)await finishConnection();else await run(async()=>{await applicationFetch(`${api}/sync`,{method:'POST',validate:isCalendarMutation})})}
onMounted(async()=>{if(connection.accountId.value)await finishConnection()})

const { locale: registryLocale } = useI18n()
</script>
