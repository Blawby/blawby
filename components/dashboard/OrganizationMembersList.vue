<template>
  <Teleport v-if="actionsTarget && data?.inviteRoles.length" :to="'#' + actionsTarget" defer>
    <UButton icon="i-lucide-user-plus" color="neutral" variant="soft" square :aria-label="$t('cms.invite_a_team_member')" :to="level.path.value + '/invite'" />
  </Teleport>
  <DashboardContentLoading v-if="status === 'pending' && !data" :label="$t('cms.loading_team')" />
  <DashboardEmptyState v-else-if="loadError" :failure="loadError" :title="$t('cms.the_team_could_not_be_loaded')" :description="getErrorMessage(loadError, $t('cms.members_request_failed'))" :actions="[{ label: $t('cms.retry'), onClick: () => refresh() }]" />
  <div v-else-if="data" class="space-y-6">
    <section aria-labelledby="team-members">
      <h2 id="team-members" class="text-sm font-semibold text-highlighted">{{ $t('cms.members') }}</h2>
      <ul v-if="data.members.length" class="divide-y divide-default">
        <li v-for="member in data.members" :key="member.id" class="py-2.5">
          <div class="flex items-start gap-2.5">
            <UAvatar :src="member.user.image || undefined" :alt="member.user.name || member.user.email" size="md" aria-hidden="true" class="mt-1.5 shrink-0" />
            <div class="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_auto] items-center">
              <NuxtLink :to="memberAvailabilityPath(member)" class="col-span-full col-start-1 row-span-2 row-start-1 grid min-w-0 grid-cols-subgrid grid-rows-subgrid">
                <span class="col-start-1 row-start-1 flex min-h-11 min-w-0 items-center pe-2 text-sm font-medium text-highlighted">
                  <span class="min-w-0 wrap-anywhere">{{ member.user.name || member.user.email }}<span v-if="member.isCurrentUser" class="text-muted"> {{ $t('cms.you') }}</span></span>
                </span>
                <span class="col-span-full row-start-2 -mt-2 wrap-anywhere text-xs text-muted">{{ member.user.email }}</span>
              </NuxtLink>
              <!-- A member holds one or more roles, as Better Auth stores them. -->
              <USelect
                v-if="member.roleChoices.length"
                :model-value="heldRoles(member)"
                multiple
                :items="member.roleChoices.map(choice => ({ ...choice, label: organizationRoleLabel(choice.value, registryLocale) }))"
                color="neutral"
                variant="ghost"
                size="sm"
                class="z-10 col-start-2 row-start-1"
                :ui="{ base: 'min-h-11 px-2', trailing: 'end-1', value: 'pe-3' }"
                :aria-label="$t('cms.role_for_value_1', { value_1: member.user.name || member.user.email })"
                :loading="roleUpdatingId === member.id"
                :disabled="busy"
                @update:model-value="value => onRoleSelected(member, [value].flat().map(String))"
              >{{ organizationRoleLabel(member.role, registryLocale) }}</USelect>
              <span v-else class="col-start-2 row-start-1 text-right text-sm text-muted">{{ organizationRoleLabel(member.role, registryLocale) }}</span>
              <UDropdownMenu v-if="member.canRemove" :items="[{ label: $t('cms.remove_member'), color: 'error', onSelect: () => { removing = member } }]" :content="{ align: 'end' }">
                <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" square class="z-10 col-start-3 row-start-1 -me-2 ms-2 size-11 justify-center" :aria-label="$t('cms.actions_for_value_1', { value_1: member.user.name || member.user.email })" :disabled="busy" />
              </UDropdownMenu>
            </div>
          </div>
          <UAlert v-if="roleUpdateError && roleUpdateErrorMemberId === member.id" class="mt-2" color="error" variant="soft" :description="roleUpdateError" />
        </li>
      </ul>
      <DashboardEmptyState v-else-if="status === 'success'" illustration="/images/empty-states/team.webp" :title="$t('cms.no_members_found_for_this_organization')" />
      <UAlert v-if="memberError" class="mt-2" color="error" variant="soft" :description="memberError" />
    </section>

    <section v-if="data.canViewInvitations" aria-labelledby="team-invitations">
      <h2 id="team-invitations" class="text-sm font-semibold text-highlighted">{{ $t('cms.pending_invitations') }}</h2>
      <ul v-if="data.invitations.length" class="divide-y divide-default">
        <li v-for="invitation in data.invitations" :key="invitation.id" class="py-2.5">
          <div class="flex min-h-11 items-center gap-2">
            <p class="min-w-0 flex-1 wrap-anywhere text-sm font-medium text-highlighted">{{ invitation.email }}</p>
            <span class="text-right text-sm text-muted">{{ organizationRoleLabel(invitation.role, registryLocale) }}</span>
            <UDropdownMenu v-if="invitation.canResend || invitation.canCancel" :items="invitationActions(invitation)" :content="{ align: 'end' }">
              <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" square class="-me-2 size-11 justify-center" :aria-label="$t('cms.actions_for_value_1', { value_1: invitation.email })" :disabled="busy" :loading="resendingInviteId === invitation.id || cancellingInviteId === invitation.id" />
            </UDropdownMenu>
          </div>
          <p class="-mt-2 text-xs text-muted">{{ $t('cms.value_1_expires_value_2', { value_1: registryText('cms_metadata.registry.pending_331551'), value_2: formatDate(invitation.expiresAt) }) }}</p>
          <p class="mt-0.5 text-xs" :class="invitation.delivery.failed ? 'text-error' : 'text-muted'">{{ invitation.delivery.message }}</p>
        </li>
      </ul>
      <DashboardEmptyState v-else-if="status === 'success'" illustration="/images/empty-states/team.webp" :title="$t('cms.no_pending_invitations')" />
      <UAlert v-if="pendingInvitationError" class="mt-2" color="error" variant="soft" :description="pendingInvitationError" />
    </section>
  </div>
  <UModal :open="removing !== null" :title="$t('cms.remove_value_1_bfc45b', { value_1: removing?.user.name || removing?.user.email || $t('cms.member_e31ab6') })" :description="$t('cms.they_lose_access_to_this_workspace_and_its_team_conversations')" @update:open="open => { if (!open) removing = null }">
    <template #footer>
      <UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" @click="removing = null" />
      <UButton :label="$t('cms.remove_member')" color="error" @click="confirmRemoval" />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { organizationRoleLabel } from '~/utils/organization-access'
const { t: registryText, locale: registryLocale } = useI18n()
import type { DropdownMenuItem } from '@nuxt/ui'
import { dashboardPanelActionsKey } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
import { formatTimestamp } from '~/utils/timezone'

import { authClient } from '~/lib/auth-client'
import { getErrorMessage } from '~/utils/errors'
import { isOrganizationMembersData, organizationMembersKey, type OrganizationMembersData } from '~/utils/organization-members'

type MemberRow = OrganizationMembersData['members'][number]
type InvitationRow = OrganizationMembersData['invitations'][number]

const route = useRoute()
const level = useRouteLevel()
const actionsTarget = inject(dashboardPanelActionsKey)
const dashboardApi = useDashboardApi()
const toast = useToast()

const dashboard = useDashboardOrganization()
const { data, error: loadError, status, refresh } = await useAsyncData(
  () => organizationMembersKey(String(route.params.org_slug)),
  () => dashboardApi('/api/dashboard/members', { validate: isOrganizationMembersData }),
)

function memberAvailabilityPath(member: MemberRow) {
  const organization = dashboard.organization.value
  if (!organization) throw createError({ statusCode: 503, get statusMessage() { return registryText('cms.dashboard_context_not_loaded') } })
  return member.isCurrentUser
    ? `/dashboard/account/profile/calendar/${encodeURIComponent(organization.id)}`
    : `/dashboard/${encodeURIComponent(organization.slug)}/team/${encodeURIComponent(member.id)}`
}

const removing = ref<MemberRow | null>(null)
const removingMemberId = ref<string | null>(null)
const cancellingInviteId = ref<string | null>(null)
const resendingInviteId = ref<string | null>(null)
const memberError = ref<string | null>(null)
const pendingInvitationError = ref<string | null>(null)

const roleUpdatingId = ref<string | null>(null)
const roleUpdateError = ref<string | null>(null)
const roleUpdateErrorMemberId = ref<string | null>(null)

const busy = computed(() => Boolean(roleUpdatingId.value || removingMemberId.value || cancellingInviteId.value || resendingInviteId.value))

function invitationActions(invitation: InvitationRow): DropdownMenuItem[] {
  const actions: DropdownMenuItem[] = []
  if (invitation.canResend) actions.push({ get label() { return registryText('cms.resend_invitation') }, onSelect: () => resendInvitation(invitation) })
  if (invitation.canCancel) actions.push({ get label() { return registryText('cms.revoke_invitation') }, color: 'error', onSelect: () => cancelInvitation(invitation.id) })
  return actions
}

function confirmRemoval() {
  const member = removing.value
  removing.value = null
  if (member) void removeMember(member.id)
}

// The member's roles as Better Auth stores them (comma-separated), in the picker's own values.
const heldRoles = (member: MemberRow) => member.roleChoices.map(choice => choice.value).filter(value => member.role.split(',').includes(value))

function onRoleSelected(member: MemberRow, roles: string[]) {
  roleUpdateError.value = null
  roleUpdateErrorMemberId.value = null
  const role = roles.join(',')
  if (busy.value || !roles.length || role === member.role) return
  void submitRoleChange(member, role)
}

async function submitRoleChange(member: MemberRow, role: string) {
  roleUpdatingId.value = member.id
  roleUpdateError.value = null
  roleUpdateErrorMemberId.value = null
  try {
    const organizationId = dashboard.organization.value?.id
    if (!organizationId) throw new Error(registryText('cms.organization_context_is_unavailable'))
    const result = await authClient.organization.updateMemberRole({ organizationId, memberId: member.id, role: role.split(',') })
    if (result.error) throw new Error(result.error.message)
    if (member.isCurrentUser) {
      await dashboard.refresh()
      if (dashboard.error.value) throw dashboard.error.value
      if (dashboard.organization.value?.role !== role) throw new Error(registryText('cms.your_role_change_could_not_be_verified'))
      const permission = await authClient.organization.hasPermission({ organizationId, permissions: { members: ['read'] } })
      if (permission.error) throw new Error(permission.error.message)
      if (!permission.data.success) {
        toast.add({ get title() { return registryText('cms.role_updated') }, color: 'success' })
        await navigateTo(memberAvailabilityPath(member))
        return
      }
    }
    await refresh()
    if (loadError.value) throw loadError.value
    if (data.value?.members.find(saved => saved.id === member.id)?.role !== role) throw new Error(registryText('cms.the_member_role_change_could_not_be_verified'))
    toast.add({ get title() { return registryText('cms.role_updated') }, color: 'success' })
  } catch (err: unknown) {
    roleUpdateError.value = getErrorMessage(err, registryText('cms.failed_to_update_member_role'))
    roleUpdateErrorMemberId.value = member.id
  } finally {
    roleUpdatingId.value = null
  }
}

async function cancelInvitation(invitationId: string) {
  if (busy.value) return
  cancellingInviteId.value = invitationId
  pendingInvitationError.value = null

  try {
    const { error } = await authClient.organization.cancelInvitation({ invitationId })

    if (error) {
      pendingInvitationError.value = error.message ?? registryText('cms.failed_to_cancel_invitation')
      return
    }

    await refresh()
    if (loadError.value) throw loadError.value
    if (!data.value || data.value.invitations.some(item => item.id === invitationId)) throw new Error(registryText('cms.the_revoked_invitation_could_not_be_verified'))
    toast.add({ get title() { return registryText('cms.invitation_revoked') }, color: 'success' })
  } catch (err) {
    pendingInvitationError.value = err instanceof Error ? err.message : registryText('cms.failed_to_cancel_invitation')
  } finally {
    cancellingInviteId.value = null
  }
}

async function resendInvitation(invitation: InvitationRow) {
  if (busy.value) return
  resendingInviteId.value = invitation.id
  pendingInvitationError.value = null
  try {
    const organizationId = dashboard.organization.value?.id
    if (!organizationId || !invitation.canResend) throw new Error(registryText('cms.invitation_details_are_unavailable'))
    const result = await authClient.organization.inviteMember({ organizationId, email: invitation.email, role: invitation.role as 'admin' | 'owner' | 'member', resend: true })
    if (result.error) throw new Error(result.error.message || registryText('cms.failed_to_resend_invitation'))
    await refresh()
    if (loadError.value) throw loadError.value
    const delivery = data.value?.invitations.find(item => item.id === invitation.id)?.delivery
    if (!delivery?.sent) throw new Error(delivery?.message ?? registryText('cms.email_delivery_is_unconfirmed'))
    toast.add({ get title() { return registryText('cms.invitation_resent') }, color: 'success' })
  } catch (error) {
    pendingInvitationError.value = getErrorMessage(error, registryText('cms.failed_to_resend_invitation'))
  } finally {
    resendingInviteId.value = null
  }
}

async function removeMember(memberId: string) {
  if (busy.value) return
  removingMemberId.value = memberId
  memberError.value = null

  try {
    const organizationId = dashboard.organization.value?.id
    if (!organizationId) throw new Error(registryText('cms.organization_context_is_unavailable'))
    const { error } = await authClient.organization.removeMember({
      memberIdOrEmail: memberId,
      organizationId,
    })
    if (error) throw new Error(error.message || registryText('cms.failed_to_remove_member'))
    await refresh()
    if (loadError.value) throw loadError.value
    if (!data.value || data.value.members.some(member => member.id === memberId)) throw new Error(registryText('cms.the_member_removal_could_not_be_verified'))
    toast.add({ get title() { return registryText('cms.member_removed') }, color: 'success' })
  } catch (err: unknown) {
    memberError.value = err instanceof Error ? err.message : registryText('cms.failed_to_remove_member')
  } finally {
    removingMemberId.value = null
  }
}

function formatDate(value: string) {
  return formatTimestamp(value, registryLocale.value, 'UTC', { dateStyle: 'medium' })
}


</script>
