<template>
  <DashboardLeafPanel id="new-team-conversation" :title="$t('cms.message_your_team')" :save-label="$t('cms.start')" :disabled="!selected.length || !!membersError || !!stayError" :saving="saving" :error="actionError" @save="start">
    <UAlert v-if="membersError || stayError" class="mb-6" color="error" :title="$t('cms.conversation_could_not_be_prepared')" :description="getErrorMessage(membersError || stayError, $t('cms.team_members_could_not_be_loaded'))" />
    <template v-if="members && !membersError && !stayError">
      <UFormField v-if="selected.length >= 2 && !stayId && !locationId" :label="$t('cms.conversation_name')" class="mb-6">
        <UInput v-model="name" :aria-label="$t('cms.conversation_name')" :placeholder="$t('cms.optional')" :maxlength="100" :disabled="saving" class="w-full" />
      </UFormField>
      <p class="mb-6 text-sm text-muted">{{ $t('cms.start_a_conversation_with_someone_already_on_your_team_guest_messages_appear') }}</p>
      <UInput v-if="teammates.length" v-model="search" icon="i-lucide-search" :placeholder="$t('cms.search_teammates')" :aria-label="$t('cms.search_teammates')" class="mb-6 w-full" />
      <div class="divide-y divide-default">
        <div v-for="member in visibleMembers" :key="member.id" class="flex items-center gap-3 py-4">
          <UAvatar :src="member.image ?? undefined" :alt="member.name" size="md" />
          <UCheckbox :model-value="selected.includes(member.id)" :label="member.name" :description="member.email" :disabled="saving" class="min-w-0 flex-1" :ui="{ root: 'flex-row-reverse justify-between', wrapper: 'min-w-0 flex-1' }" @update:model-value="toggle(member.id, $event === true)" />
        </div>
      </div>
      <DashboardEmptyState v-if="!visibleMembers.length" :illustration="search ? '/images/empty-states/search-empty.webp' : '/images/empty-states/team.webp'" :title="search ? $t('cms.no_teammates_match_your_search') : $t('cms.you_re_the_only_person_on_this_team')" />
      <UButton v-if="!teammates.length && permissions?.invite" :label="$t('cms.invite_a_teammate')" :to="`/dashboard/${route.params.org_slug}/team/invite`" color="neutral" variant="soft" />
      <p v-else-if="!teammates.length" class="text-sm text-muted">{{ $t('cms.ask_the_business_owner_to_invite_a_teammate') }}</p>
      <p v-if="location" class="mt-8 text-base text-muted">{{ $t('cms.about_value_1', { value_1: location.title }) }}</p>
      <p v-if="stay" class="mt-8 text-base text-muted">{{ $t('cms.about_value_1_value_2', { value_1: stay.check_in_date, value_2: stay.check_out_date }) }}</p>
    </template>
  </DashboardLeafPanel>
</template>
<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
import { isTeamMembersResponse } from '~/lib/components/workspace/messages/team-thread-client'
import type { StayTurnover } from '~/server/domain/stays'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', tab: 'messages' })
const route = useRoute()
const dashboard = useDashboardOrganization()
const { permissions } = useOrganizationSettingsNavigation(dashboard.organization, ref(null))
const session = authClient.useSession()
// The member picker must know its caller before offering anyone as a recipient.
if (session.value.isPending) await session.value.refetch()
if (session.value.error) throw createError({ statusCode: session.value.error.status || 503, statusMessage: getErrorMessage(session.value.error, t('cms.your_session_could_not_be_loaded')) })
const api = useDashboardApi()
const selected = ref<string[]>([])
const name = ref('')
let attempt: { identity: string; key: string } | null = null
const search = ref('')
const actionError = ref('')
const saving = ref(false)
// Context comes from the caller, never from whichever stay or location happens to be first.
for (const field of ['stayId', 'locationId']) {
  const value = route.query[field]
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw createError({ statusCode: 400, get statusMessage() { return t('cms.value_1_must_name_one_explicit_context', { value_1: field }) } })
}
// A stay's conversation names its booking.
const stayId = typeof route.query.stayId === 'string' ? route.query.stayId : null
const locationId = typeof route.query.locationId === 'string' ? route.query.locationId : null
const location = locationId ? dashboard.locations.value.find(location => location.id === locationId) : null
if (locationId && !location) throw createError({ statusCode: 404, get statusMessage() { return t('cms.that_conversation_location_is_not_available_in_this_workspace') } })
const { data: members, error: membersError } = await useAsyncData(`team-members:${dashboard.organizationId.value}`, () => api('/api/dashboard/team/members', { validate: isTeamMembersResponse }))
const { data: stayData, error: stayError } = await useAsyncData(`team-compose-stay:${dashboard.organizationId.value}:${stayId}`, () => stayId ? api(dashboardBookingPath(stayId), {
  validate: (value): value is { booking: Omit<StayTurnover, 'id'> & { booking_id: string } } => isRecord(value) && isRecord(value.booking) && value.booking.booking_id === stayId && typeof value.booking.check_in_date === 'string' && typeof value.booking.check_out_date === 'string',
}) : Promise.resolve(null))
const stay = computed(() => stayData.value?.booking)
const teammates = computed(() => members.value?.members.filter(member => member.id !== session.value.data?.user.id) ?? [])
const visibleMembers = computed(() => teammates.value.filter(member => `${member.name} ${member.email}`.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())))
function toggle(id: string, checked: boolean) { selected.value = checked ? [...selected.value, id] : selected.value.filter(memberId => memberId !== id) }
async function start() {
  if (saving.value || !selected.value.length) return
  saving.value = true
  actionError.value = ''
  try {
    const body = { member_user_ids: [...selected.value].sort(), ...(selected.value.length >= 2 && !stayId && !locationId && name.value.trim() ? { name: name.value.trim() } : {}), ...(stayId ? { booking_id: stayId } : {}), ...(locationId ? { location_id: locationId } : {}) }
    const identity = JSON.stringify(body)
    if (attempt?.identity !== identity) attempt = { identity, key: crypto.randomUUID() }
    const thread = await api('/api/dashboard/team/threads', {
      method: 'POST', body: { ...body, idempotency_key: attempt.key },
      validate: (value): value is { conversation_id: string } => isRecord(value) && typeof value.conversation_id === 'string' && Boolean(value.conversation_id),
    })
    await navigateTo({ path: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/messages/${encodeURIComponent(thread.conversation_id)}`, query: { kind: 'team' } })
  } catch (error) { actionError.value = getErrorMessage(error, t('cms.the_conversation_could_not_be_started')) }
  finally { saving.value = false }
}
</script>
