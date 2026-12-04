<template>
 <DashboardIndexPanel id="member-availability" :title="$t('cms.profile_availability')" :auto-open="to('hours')">
  <UAlert v-if="editor.error.value" color="error" :description="editor.error.value" />
  <UButton v-if="!editor.loaded.value && editor.error.value" color="neutral" variant="outline" @click="editor.load">{{ $t('cms.retry') }}</UButton>
  <EditorNavigationList v-if="editor.loaded.value" :groups="groups" :active-item="level.child.value" />
 </DashboardIndexPanel>
</template>
<script setup lang="ts">
import EditorNavigationList, {type EditorNavigationGroup} from './EditorNavigationList.vue'
import {createMemberAvailabilityEditor,memberAvailabilityKey} from '~/composables/useMemberAvailabilityEditor'
const { t } = useI18n()

const props=defineProps<{organizationId:string;memberId:string;admin?:boolean;self?:boolean}>()
const level=useRouteLevel(),route=useRoute(),router=useRouter()
const editor=createMemberAvailabilityEditor(props.organizationId,props.memberId,Boolean(props.admin),Boolean(props.self))
provide(memberAvailabilityKey,editor)
const to=(segment:string)=>router.resolve({path:`${level.path.value}/${segment}`,query:route.query}).fullPath
const groups=computed<EditorNavigationGroup[]>(()=>[
 {id:'availability',items:[{ id: 'hours', icon: 'i-lucide-clock', get label() { return t('cms.hours') },get summary() { return editor.record.value?.timezone??t('cms.not_set') },to:to('hours')},{ id: 'time-off', icon: 'i-lucide-calendar-off', get label() { return t('cms.time_off') },get summary() { return editor.record.value?.time_off == null?t('cms.not_set'):t('cms.value_1_dates', { value_1: editor.record.value.time_off.length }) },to:to('time-off')}]},
 {id:'profile',items:[{ id: 'profile', icon: 'i-lucide-contact-round', get label() { return t('cms.public_profile') },get summary() { return !editor.record.value?t('cms.not_set'):editor.record.value.public_approved?t('cms.published'):t('cms.not_published') },to:to('profile')}]},
 ...(props.self?[{id:'connect',items:[{id:'google-calendar',get label() { return t('cms.google_calendar_sync') },get summary() { return editor.record.value?.calendar_account_id?t('cms.connected'):t('cms.not_connected') },lead:{icon:'i-logos-google-calendar'},to:to('google-calendar')}]}]:[]),
])
await editor.load()
</script>
