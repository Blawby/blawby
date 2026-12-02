<template>
 <DashboardLeafPanel id="personal-google-calendar" icon="i-logos-google-calendar" :title="$t('cms.google_calendar_sync')" :lead="$t('cms.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show')" :footer="Boolean(editor.record.value?.calendar_account_id) && (entitled || Boolean(editor.record.value?.calendar_ids.length))" :disabled="enabled === Boolean(editor.record.value?.calendar_ids.length)" :saving="editor.saving.value" :error="editor.error.value || connection.error.value || ''" @cancel="revert" @save="save">
  <!-- Nothing to edit until the schedule has been read; a failed read is the error above. -->
  <template v-if="editor.loaded.value">
    <!-- The sync is Business. A selection kept from a lapsed plan can still be turned off. -->
    <OfferCard v-if="!entitled && !editor.record.value?.calendar_ids.length" :offer="offer('calendar_sync', registryLocale)" />
    <template v-else-if="editor.record.value?.calendar_account_id">
     <div class="flex items-center gap-3 pb-6"><UIcon name="i-logos-google-calendar" class="size-8" /><span class="text-base font-medium text-highlighted">{{ $t('cms.google_calendar') }}</span><UBadge class="ml-auto" color="success" variant="subtle">{{ $t('cms.connected') }}</UBadge></div>
     <SettingRow v-model="enabled" :label="$t('cms.check_my_calendar_for_conflicts')" :description="$t('cms.clients_can_t_book_you_when_google_calendar_shows_you_busy_only')" :disabled="!entitled && !enabled" />
     <UButton class="mt-6" color="neutral" variant="outline" :disabled="editor.saving.value" :loading="connection.linking.value" @click="connect">{{ $t('cms.reconnect_google_calendar') }}</UButton>
    </template>
    <template v-else>
     <p v-if="!editor.record.value?.timezone" class="mb-6 text-muted">{{ $t('cms.choose_your_timezone_in_hours_before_connecting_google_calendar') }}</p>
     <UButton icon="i-simple-icons-google" size="xl" block :disabled="!editor.record.value?.timezone" :loading="editor.saving.value || connection.linking.value" @click="connect">{{ $t('cms.connect_google_calendar') }}</UButton>
    </template>
    <UButton v-if="connection.accountId.value && editor.error.value" class="mt-6" color="neutral" variant="outline" :loading="editor.saving.value" @click="save">{{ $t('cms.retry') }}</UButton>
  </template>
 </DashboardLeafPanel>
</template>
<script setup lang="ts">
import SettingRow from './SettingRow.vue'
import OfferCard from './OfferCard.vue'
import { offer } from '~/shared/offers'
import {useMemberAvailabilityEditor} from '~/composables/useMemberAvailabilityEditor'
import {MEMBER_BUSY_SCOPES} from '~/shared/member-scheduling'
const { t } = useI18n()

const editor=useMemberAvailabilityEditor()
const entitled=computed(()=>editor.calendarSync.value)
const connection=useIntegrationConnection('google',MEMBER_BUSY_SCOPES)
const enabled=ref(Boolean(editor.record.value?.calendar_ids.length))
function revert(){enabled.value=Boolean(editor.record.value?.calendar_ids.length)}
watch(()=>editor.record.value,revert,{immediate:true})
async function connect(){
 if(!editor.record.value?.timezone){editor.error.value=t('cms.choose_your_timezone_in_hours_first');return}
 await connection.connect({access_type:'offline',prompt:'consent select_account'},editor.record.value.calendar_account_id??undefined)
}
async function save(){
 const selected=editor.record.value?.calendar_account_id
 if(connection.accountId.value && selected){
  if(connection.accountId.value!==selected){connection.error.value=t('cms.that_is_a_different_google_account_reconnect_using_the_account_already_selected');return}
  await connection.clear()
  return
 }
 await editor.calendar(enabled.value || Boolean(connection.accountId.value),connection.accountId.value??selected??undefined)
 if(!editor.error.value)await connection.clear()
}
onMounted(()=>{
 watch(()=>editor.loaded.value && connection.accountId.value,async accountId=>{
  if(!accountId)return
  if(!editor.record.value?.calendar_account_id)enabled.value=true
  await save()
 },{immediate:true})
})

const { locale: registryLocale } = useI18n()
</script>
