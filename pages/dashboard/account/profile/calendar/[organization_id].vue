<template>
 <MemberAvailabilityIndex v-if="member" :key="`${organizationId}:${member.id}`" :organization-id="organizationId" :member-id="member.id" :admin="data?.canManage" self />
 <DashboardLeafPanel v-else id="availability-loading" :title="$t('cms.profile_availability')" :footer="false" :error="error ? getErrorMessage(error,$t('cms.your_profile_and_availability_could_not_be_loaded')) : ''" />
</template>
<script setup lang="ts">
import MemberAvailabilityIndex from '~/components/dashboard/MemberAvailabilityIndex.vue'
import { authClient } from '~/lib/auth-client'
const { t } = useI18n()

definePageMeta({layout:'dashboard'})
const route=useRoute(),organizationId=String(route.params.organization_id)
const {data,error}=await useAsyncData(`my-scheduling-member:${organizationId}`,async()=>{
 const [members,permission]=await Promise.all([
  applicationFetch<{members:{id:string;self:boolean}[]}>(`/api/organizations/${organizationId}/members/scheduling`,{query:{view:'assignment'},validate:(v):v is {members:{id:string;self:boolean}[]}=>isRecord(v)&&Array.isArray(v.members)&&v.members.every(m=>isRecord(m)&&typeof m.id==='string'&&typeof m.self==='boolean')}),
  authClient.organization.hasPermission({organizationId,permissions:{members:['update']}}),
 ])
 if(permission.error)throw new Error(permission.error.message||t('cms.your_profile_publishing_permission_could_not_be_checked'))
 return {...members,canManage:permission.data.success}
})
const member=computed(()=>data.value?.members.find(m=>m.self))
if(data.value&&!member.value)throw createError({statusCode:403,get statusMessage() { return t('cms.you_are_not_a_member_of_this_organization') }})
</script>
