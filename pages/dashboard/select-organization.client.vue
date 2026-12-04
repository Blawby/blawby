<template>
  <!--
    Which organization this session is in. A person who belongs to more than one is
    asked rather than sent somewhere by list order (#905), so nothing here is
    preselected and nothing is entered until Better Auth says the session moved.
  -->
  <div class="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 px-4 py-12">
    <div>
      <h1 class="text-2xl font-semibold text-highlighted">{{ $t('cms.choose_an_organization') }}</h1>
      <p class="mt-2 text-sm text-muted">{{ $t('cms.you_work_on_more_than_one_pick_the_one_to_open') }}</p>
    </div>

    <UAlert
      v-if="listError"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      :description="getErrorMessage(listError, $t('cms.your_organizations_could_not_be_loaded'))"
    />

    <UAlert
      v-if="failure"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      :description="failure"
    />

    <!-- Rows on the page itself, a hairline between them, as every list in the dashboard is. -->
    <div v-if="organizations.length">
      <button
        v-for="organization in organizations"
        :key="organization.id"
        type="button"
        class="flex w-full items-center gap-4 border-b border-default py-6 text-left transition-colors last:border-b-0 hover:bg-elevated disabled:opacity-60"
        :disabled="Boolean(entering)"
        @click="enter(organization)"
      >
        <span class="min-w-0 flex-1 text-base text-highlighted">{{ organization.name }}</span>
        <UIcon
          v-if="entering === organization.id"
          name="i-lucide-loader-circle"
          class="size-5 shrink-0 animate-spin text-muted"
        />
        <UIcon v-else name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </button>
    </div>

    <DashboardEmptyState v-else-if="!listError" illustration="/images/empty-states/homes.webp" :title="$t('cms.this_account_belongs_to_no_organization_yet')" />
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { buildPostLoginUrl, validatedInternalPath } from '~/shared/auth/return-target'
import { isNewSalePlan } from '~/shared/billing-model'
const { t } = useI18n()


// No organization scope yet, so no dashboard chrome and no scoped context.
definePageMeta({ layout: 'standalone' })
useSeoMeta({ title: () => t('cms.choose_an_organization_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
if (route.query.plan !== undefined && !isNewSalePlan(route.query.plan)) {
  throw createError({ statusCode: 400, get statusMessage() { return t('cms.unknown_checkout_plan') }, fatal: true })
}
const session = authClient.useSession()
const { data: organizationList, error: listError } = await useAsyncData('select-organization', async () => {
  const { data, error } = await authClient.organization.list()
  if (error) throw new Error(error.message || t('cms.your_organizations_could_not_be_loaded'))
  return data
})
const organizations = computed(() => organizationList.value ?? [])
const failure = ref<string | null>(null)
const entering = ref<string | null>(null)

// The plan and redirect ride through the chooser so the destination stays decided
// in one place — `/api/post-login` — rather than being rebuilt here.
const plan = computed(() => isNewSalePlan(route.query.plan) ? route.query.plan : undefined)
const redirect = computed(() => validatedInternalPath(route.query.redirect))

async function enter(organization: { id: string }) {
  if (entering.value) return
  // Only an organization Better Auth listed may be chosen; a membership that ended
  // since is refused by setActive below.
  if (!organizations.value.some(candidate => candidate.id === organization.id)) {
    failure.value = 'That organization is no longer available to this account.'
    return
  }
  entering.value = organization.id
  failure.value = null
  const { error } = await authClient.organization.setActive({ organizationId: organization.id })
  if (error) {
    // Never navigate as though it became active.
    failure.value = error.message || 'Could not open that organization.'
    entering.value = null
    return
  }
  await session.value.refetch()
  await navigateTo(buildPostLoginUrl({
    plan: plan.value,
    redirect: redirect.value,
  }), { external: true })
}
</script>
