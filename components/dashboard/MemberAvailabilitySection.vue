<template>
 <DashboardIndexPanel :id="`member-${section}`" :title="section === 'hours' ? $t('cms.hours') : $t('cms.public_profile')" :auto-open="groups[0]?.items[0]?.to">
  <EditorNavigationList :groups="groups" :active-item="level.child.value" />
 </DashboardIndexPanel>
</template>
<script setup lang="ts">
import EditorNavigationList,{type EditorNavigationGroup} from './EditorNavigationList.vue'
import {useMemberAvailabilityEditor} from '~/composables/useMemberAvailabilityEditor'
import {timezoneLabel} from '~/utils/timezone'
import {WEEK_ROWS} from '~/lib/components/workspace/location/hours'
const { t } = useI18n()

const props=defineProps<{section:'hours'|'profile'}>()
const editor=useMemberAvailabilityEditor(),level=useRouteLevel(),route=useRoute(),router=useRouter()
const to=(segment:string)=>router.resolve({path:`${level.path.value}/${segment}`,query:route.query}).fullPath
const groups=computed<EditorNavigationGroup[]>(()=>props.section==='hours'?[
 {id:'timezone',items:[{ id: 'timezone', icon: 'i-lucide-globe-2', get label() { return t('cms.timezone') },get summary() { return editor.record.value?.timezone?timezoneLabel(editor.record.value.timezone):t('cms.not_set') },to:to('timezone')}]},
 {id:'week',items:WEEK_ROWS.map(day=>({id:day.slug,label:day.label,get summary() { return editor.record.value?.weekly == null?t('cms.not_set'):editor.record.value.weekly.filter(w=>w.weekday===day.value).map(w=>`${w.start}–${w.end}`).join(', ')||t('cms.unavailable') },to:to(day.slug)}))},
]:[{id:'profile',items:[{id:'name',get label() { return t('cms.name') },summary:editor.record.value?.public_name??undefined,to:to('name')},{id:'photo',get label() { return t('cms.photo') },to:to('photo')},{id:'bio',get label() { return t('cms.about_you') },summary:editor.record.value?.public_bio??undefined,to:to('bio')},...(editor.admin?[{id:'published',get label() { return t('cms.publish_profile') },get summary() { return editor.record.value?.public_approved?t('cms.published'):t('cms.not_published') },to:to('published')}]:[])]}])
</script>
