<template>
  <!--
    The one way the agenda is narrowed, on Today and on Calendar: Airbnb keeps
    its filters behind a single control rather than scattering selects across
    the screen. Which rows appear depends on what the surface has to narrow by.
  -->
  <UPopover v-model:open="open" :content="{ align: 'end', side: 'bottom', sideOffset: 10 }">
    <UButton
      icon="i-lucide-sliders-horizontal"
      :color="active ? 'primary' : 'neutral'"
      :variant="active ? 'solid' : 'soft'"
      square
      class="rounded-full"
      :aria-label="$t('cms.filter_activity')"
    />

    <template #content>
      <div class="w-72 space-y-4 p-4">
        <div class="flex items-center justify-between gap-3">
          <p class="font-semibold text-highlighted">{{ $t('cms.filters') }}</p>
          <UButton v-if="active" :label="$t('cms.clear')" color="neutral" variant="ghost" size="xs" @click="clear" />
        </div>
        <UAlert v-if="failure" color="error" variant="soft" :description="getErrorMessage(failure, $t('cms.the_filter_could_not_be_applied'))" />
        <UAlert v-if="membersError" color="error" variant="soft" :description="getErrorMessage(membersError, $t('cms.team_members_could_not_be_loaded'))" />
        <UFormField v-if="locations" :label="organization?.vertical === 'service' ? $t('cms.office') : $t('cms.location')">
          <USelect v-model="filters.locationId" :items="locationOptions" class="w-full" />
        </UFormField>
        <UFormField v-if="kinds.length > 1" :label="$t('cms.activity')">
          <USelect v-model="filters.kind" :items="kindOptions" class="w-full" />
        </UFormField>
        <UFormField v-if="memberOptions.length > 1" :label="assigneeLabel">
          <USelect v-model="filters.assignedMemberId" :items="memberOptions" class="w-full" />
        </UFormField>
      </div>
    </template>
  </UPopover>
</template>

<script setup lang="ts">
import type { AgendaKind, AgendaLocation } from '~/server/utils/dashboard-agenda'
import { threadFilterLabel } from '~/lib/components/workspace/messages/guest-thread-client'
import { getVerticalCopy } from '~/utils/vertical-copy'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


const props = defineProps<{
  /** The branches to narrow by; omitted where the header already names one, as on Calendar. */
  locations?: AgendaLocation[]
  kinds: AgendaKind[]
  /** The business whose team can be assigned; omitted for the account, which has no team. */
  organizationId?: string | null
}>()

const { filters, active, clear, failure } = useAgendaFilters()
const open = ref(false)
const { organization } = useDashboardOrganization()
const assigneeLabel = computed(() => organization.value ? getVerticalCopy(organization.value.vertical, registryLocale.value).assigneeLabel : t('cms.assigned_team_member'))

const { data: members, error: membersError, execute: loadMembers } = useMemberSchedulingList(() => props.organizationId, true)
watch(open, shown => {
  if (shown && props.organizationId && !members.value) void loadMembers()
})

// A person is their face and a branch its picture, as the rows that list them draw it.
const locationOptions = computed(() => [
  { get label() { return organization.value?.vertical === 'service' ? t('cms.all_offices') : t('cms.all_locations') }, value: AGENDA_FILTER_ALL },
  ...(props.locations ?? []).map(location => ({ label: location.title, value: location.id, ...(location.image_url ? { avatar: { src: location.image_url } } : { icon: 'i-lucide-map-pin' }) })),
])
const kindOptions = computed(() => [
  { get label() { return t('cms.all_activity') }, value: AGENDA_FILTER_ALL },
  ...props.kinds.map(kind => ({ get label() { return kind === 'post' ? t('cms.posts') : threadFilterLabel(kind, organization.value?.vertical) }, value: kind })),
])
const memberOptions = computed(() => [
  { get label() { return t('cms.everyone') }, value: AGENDA_FILTER_ALL },
  ...(members.value?.members ?? []).map(member => ({ label: member.name, value: member.id, ...(member.image ? { avatar: { src: member.image } } : { icon: 'i-lucide-user' }) })),
])
</script>
