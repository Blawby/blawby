<template>
 <!-- Personal has no organization of its own, so availability starts by naming one. Inside an organization, Account settings opens that organization's availability directly. -->
 <DashboardIndexPanel id="availability-organizations" :title="$t('cms.profile_availability')">
  <EditorNavigationList :groups="groups" />
 </DashboardIndexPanel>
</template>
<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import { dashboardWorkspaceLinksKey } from '~/lib/components/workspace/dashboard/dashboardScopeHeaderContext'
definePageMeta({layout:'dashboard'})
const level=useRouteLevel()
// The shell's workspace read, with each organization's mark; the shell reports its own failure.
const workspaces=inject(dashboardWorkspaceLinksKey)!
const groups=computed(()=>[{id:'organizations',items:workspaces.value.map(org=>({id:org.id,label:org.name,lead:{image:org.image_url,alt:org.name},to:`${level.path.value}/${encodeURIComponent(org.id)}`}))}])
</script>
