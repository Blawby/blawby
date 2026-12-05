<template>
 <DashboardLeafPanel id="personal-google-calendar" icon="i-logos-google-calendar" :title="document.title" :lead="control.lead" :save-label="control.save_label" :cancel-label="control.cancel_label" :footer="Boolean(editor.record.value?.calendar_account_id) && (entitled || Boolean(editor.record.value?.calendar_ids.length))" :disabled="enabled === Boolean(editor.record.value?.calendar_ids.length)" :saving="editor.saving.value" :error="editor.error.value || connection.error.value || ''" @cancel="revert" @save="save">
  <!-- Nothing to edit until the schedule has been read; a failed read is the error above. -->
  <template v-if="editor.loaded.value">
    <!-- The sync is Business. A selection kept from a lapsed plan can still be turned off. -->
    <OfferCard v-if="!entitled && !editor.record.value?.calendar_ids.length" :offer="offer('calendar_sync', registryLocale)" :to="control.billing_to" :can-update-billing="Boolean(control.billing_to)" :owner-message="control.labels.locked_detail" />
    <template v-else-if="editor.record.value?.calendar_account_id">
     <div class="flex items-center gap-3 pb-6"><UIcon name="i-logos-google-calendar" class="size-8" /><span class="text-base font-medium text-highlighted">{{ control.labels.provider }}</span><UBadge class="ml-auto" color="success" variant="subtle">{{ control.labels.linked }}</UBadge></div>
     <SettingRow v-model="enabled" :label="control.labels.enabled!" :description="control.labels.enabled_detail" :disabled="!entitled && !enabled" />
     <UButton class="mt-6" color="neutral" variant="outline" :disabled="editor.saving.value" :loading="connection.linking.value" @click="connect">{{ control.labels.reconnect }}</UButton>
    </template>
    <template v-else>
     <p v-if="!editor.record.value?.timezone" class="mb-6 text-muted">{{ control.labels.timezone_required }}</p>
     <UButton icon="i-simple-icons-google" size="xl" block :disabled="!editor.record.value?.timezone" :loading="editor.saving.value || connection.linking.value" @click="connect">{{ control.labels.connect }}</UButton>
    </template>
    <UButton v-if="connection.accountId.value && editor.error.value" class="mt-6" color="neutral" variant="outline" :loading="editor.saving.value" @click="save">{{ control.labels.retry }}</UButton>
  </template>
  <DashboardScreenDocument v-if="document.rows.length || document.issues?.length" :document="document" />
 </DashboardLeafPanel>
</template>
<script setup lang="ts">
import SettingRow from './SettingRow.vue'
import DashboardScreenDocument from './DashboardScreenDocument.vue'
import OfferCard from './OfferCard.vue'
import { offer } from '~/shared/offers'
import {useMemberAvailabilityEditor} from '~/composables/useMemberAvailabilityEditor'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import {MEMBER_BUSY_SCOPES} from '~/shared/member-scheduling'
const props = defineProps<{ document: CatalogScreenDocument; control: NonNullable<CatalogScreenDocument['schedule_control']> }>()
const emit = defineEmits<{ reconnected: [] }>()
const editor=useMemberAvailabilityEditor()
const entitled=computed(()=>editor.calendarSync.value)
const connection=useIntegrationConnection('google',MEMBER_BUSY_SCOPES)
const enabled=ref(Boolean(editor.record.value?.calendar_ids.length))
function revert(){enabled.value=Boolean(editor.record.value?.calendar_ids.length)}
watch(()=>editor.record.value,revert,{immediate:true})
async function connect(){
 if(!editor.record.value?.timezone){editor.error.value=props.control.labels.timezone_required!;return}
 await connection.connect({access_type:'offline',prompt:'consent select_account'},editor.record.value.calendar_account_id??undefined)
}
async function save(){
 const selected=editor.record.value?.calendar_account_id
 if(connection.accountId.value && selected){
  if(connection.accountId.value!==selected){connection.error.value=props.control.labels.different_account!;return}
  await connection.clear()
  emit('reconnected')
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
