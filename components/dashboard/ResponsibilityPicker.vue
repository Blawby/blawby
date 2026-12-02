<template>
  <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, $t('cms.people_could_not_be_loaded'))" :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'outline', onClick: () => refresh() }]" />
  <DashboardContentLoading v-else-if="status !== 'success'" :label="$t('cms.loading_people')" />
  <template v-else>
    <UAlert v-if="assignmentError" class="mb-3" color="error" variant="soft" :description="assignmentError" />
    <URadioGroup v-model="selection" :items="options" :disabled="disabled" variant="card" indicator="end" color="neutral" class="w-full" :ui="{ item: 'items-center' }">
      <template #label="{ item }">
        <span class="flex items-center gap-3">
          <UAvatar v-if="item.value !== 'unassigned'" :src="item.avatar ?? undefined" :alt="item.label" size="md" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </span>
      </template>
    </URadioGroup>
  </template>
</template>

<script setup lang="ts">
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


const props = withDefaults(defineProps<{ organizationId: string; required?: boolean; profiles?: boolean; peopleLabel?: string; disabled?: boolean }>(), {required: false, profiles: false, disabled: false})
const peopleLabel = computed(() => props.peopleLabel === undefined ? t('cms.guests') : props.peopleLabel)

// A Better Auth membership ID, not a user ID.
const memberId = defineModel<string | null>('memberId', { required: true })
const { data, error, status, refresh } = await useMemberSchedulingList(() => props.organizationId)
const assignmentError = computed(() => {
  if (!data.value) return null
  if (memberId.value && !data.value.members.some(member => member.id === memberId.value)) return t('cms.the_assigned_person_is_no_longer_a_member_of_this_workspace')
  return null
})
const selection = computed({
  get: () => memberId.value ?? 'unassigned',
  set: (value: string | undefined) => { memberId.value = value && value !== 'unassigned' ? value : null },
})
const options = computed(() => data.value ? [
  { value: 'unassigned', get label() { return t('cms.unassigned') }, get description() { return t('cms.no_person_is_assigned') }, avatar: null, disabled: props.required },
  ...data.value.members.map(member => ({
    value: member.id, label: member.name, avatar: props.profiles ? member.scheduling?.public_photo_url || member.image : member.image,
    get description() { return props.profiles ? member.scheduling?.public_approved === 1 ? t('cms.profile_published') : t('cms.profile_not_published_value_1_can_t_see_it_yet', { value_1: peopleLabel.value }) : undefined },
  })),
] : [])
</script>
