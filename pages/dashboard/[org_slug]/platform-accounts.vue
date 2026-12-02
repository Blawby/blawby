<template>
  <DashboardIndexPanel id="platform-accounts" :title="$t('cms.platform_accounts')" column="reading">
    <div>
      <div class="space-y-6">
        <p class="text-sm text-muted"> {{ $t('cms.every_account_on_the_platform_impersonating_opens_that_person_s_dashboard_exactly') }} </p>

        <UAlert v-if="impersonateError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="impersonateError" />

        <!-- A link from the onboarding email names one account and the business
             it opens. Showing it never impersonates; the button does. -->
        <template v-if="target">
          <UAlert v-if="targetError" color="error" variant="soft" :title="$t('cms.could_not_open_this_customer')" :description="getErrorMessage(targetError, $t('cms.failed_to_load_this_account'))" />
          <DashboardSurface v-else-if="targetUser && targetUser.id === target.userId" :presentation="dashboardPresentation" class="flex flex-wrap items-center justify-between gap-3" data-testid="focused-account">
            <div class="min-w-0">
              <p class="truncate text-base text-highlighted">{{ targetUser.name || targetUser.email }}</p>
              <p class="truncate text-sm text-muted">{{ targetUser.email }}</p>
            </div>
            <UButton
              size="sm"
              class="rounded-full"
              :disabled="targetUser.id === currentUserId"
              :loading="impersonatingUserId === targetUser.id"
              @click="impersonate(targetUser.id, target.organizationId)"
            > {{ $t('cms.impersonate_and_open_their_business') }} </UButton>
          </DashboardSurface>
        </template>

        <UAlert v-if="loadError" color="error" variant="soft" :title="$t('cms.could_not_load_accounts')" :description="getErrorMessage(loadError, $t('cms.failed_to_load_accounts'))" />

        <ul v-else>
          <li v-for="user in users" :key="user.id" class="flex flex-wrap items-center justify-between gap-3 border-b border-default py-6 last:border-b-0">
            <div class="min-w-0">
              <p class="truncate text-base text-highlighted">{{ user.name || user.email }}</p>
              <p class="truncate text-sm text-muted">{{ user.email }}<span v-if="user.role && user.role !== 'user'"> · {{ user.role }}</span><span v-if="user.banned"> {{ $t('cms.banned') }}</span></p>
            </div>
            <UButton
              size="sm"
              color="neutral"
              variant="soft"
              class="rounded-full"
              :disabled="user.id === currentUserId"
              :loading="impersonatingUserId === user.id"
              @click="impersonate(user.id)"
            > {{ $t('cms.impersonate') }} </UButton>
          </li>
          <li v-if="!users.length" class="py-6 text-sm text-muted">{{ $t('cms.no_accounts_yet') }}</li>
        </ul>
        <div v-if="total > pageSize" class="flex items-center justify-between gap-3">
          <p class="text-sm text-muted">{{ $t('cms.showing_value_1_value_2_of_value_3', { value_1: offset + 1, value_2: offset + users.length, value_3: total }) }}</p>
          <div class="flex gap-2">
            <UButton color="neutral" variant="soft" :disabled="loading || offset === 0" @click="offset -= pageSize">{{ $t('cms.previous') }}</UButton>
            <UButton color="neutral" variant="soft" :disabled="loading || offset + users.length >= total" @click="offset += pageSize">{{ $t('cms.next') }}</UButton>
          </div>
        </div>
      </div>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { authClient } from '~/lib/auth-client'
import { canOpenPlatformAccounts } from '~/utils/platform-admin-access'
const { t } = useI18n()


// Every account on the platform, and the one platform-only tool a Better Auth
// admin has: pick a person and act as them. It sits beside Team and Billing
// because it is about accounts rather than about a site — under a site's URL it
// read as "this site's people", which it has never been. It exists only inside
// Blawby's own organization and only for a Better Auth admin; anywhere else
// it is not a page, the same rule that decides Menu's row.
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })

const dashboard = useDashboardOrganization()
const session = authClient.useSession()
// The ClientOnly dashboard may mount this page before Better Auth's shared session has resolved.
if (session.value.isPending) await session.value.refetch()
if (session.value.error) throw createError({ statusCode: session.value.error.status || 503, statusMessage: getErrorMessage(session.value.error, t('cms.your_session_could_not_be_loaded')) })
if (!dashboard.organization.value || !canOpenPlatformAccounts(dashboard.organization.value, (session.value.data?.user as { role?: string | null } | undefined)?.role)) {
  throw createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } })
}

useSeoMeta({ title: () => t('cms.platform_accounts_blawby_dashboard'), robots: 'noindex, nofollow' })

interface PlatformUser { id: string; name: string | null; email: string; role?: string | null; banned?: boolean | null }

const impersonateError = ref<string | null>(null)
const currentUser = computed(() => session.value.data?.user ?? null)
const refreshSession = () => session.value.refetch()
const currentUserId = computed(() => currentUser.value?.id ?? null)

const pageSize = 50
const offset = ref(0)
const impersonatingUserId = ref<string | null>(null)
const toPlatformUser = (user: { id: string, name?: string | null, email: string, role?: string | null, banned?: boolean | null }): PlatformUser =>
  ({ id: user.id, name: user.name ?? null, email: user.email, role: user.role ?? null, banned: user.banned ?? null })

// With a business named, Better Auth makes it the impersonated session's active
// organization, which it refuses unless the person belongs to it; refused, the
// impersonation is stopped rather than left open on some other business.
async function impersonate(userId: string, organizationId?: string) {
  impersonatingUserId.value = userId
  impersonateError.value = null
  try {
    const result = await authClient.admin.impersonateUser({ userId })
    if (result.error) throw new Error(result.error.message)
    if (organizationId) {
      const active = await authClient.organization.setActive({ organizationId })
        .catch((error: unknown) => ({ data: null, error: { message: error instanceof Error ? error.message : String(error) } }))
      if (active.error || !active.data) {
        const stopped = await authClient.admin.stopImpersonating()
        if (stopped.error) throw new Error(t('cms.value_1_and_impersonation_could_not_be_stopped_value_2', { value_1: active.error?.message ?? t('cms.the_organization_could_not_be_opened'), value_2: stopped.error.message }))
        throw new Error(t('cms.this_person_cannot_open_that_organization_value_1', { value_1: active.error?.message ?? t('cms.it_was_not_found') }))
      }
      await refreshSession()
      await navigateTo(`/dashboard/${active.data.slug}`)
      return
    }
    await refreshSession()
    await navigateTo('/dashboard')
  } catch (error) {
    impersonateError.value = error instanceof Error ? error.message : t('cms.failed_to_impersonate')
  } finally {
    impersonatingUserId.value = null
  }
}

const route = useRoute()
const target = computed(() => {
  const userId = typeof route.query.user === 'string' ? route.query.user : null
  const organizationId = typeof route.query.organization === 'string' ? route.query.organization : null
  return userId && organizationId ? { userId, organizationId } : null
})

// The page of accounts and, from an onboarding link, the one account it names load together.
const [{ data: page, pending: loading, error: loadError }, { data: targetUser, error: targetError }] = await Promise.all([
  useAsyncData(() => `platform-accounts:${offset.value}`, async () => {
    const result = await authClient.admin.listUsers({
      query: { limit: pageSize, offset: offset.value, sortBy: 'createdAt', sortDirection: 'desc' },
    })
    if (result.error) throw new Error(result.error.message)
    return { users: result.data.users.map(toPlatformUser), total: result.data.total }
  }),
  useAsyncData(() => `platform-account:${target.value?.userId ?? ''}`, async () => {
    const userId = target.value?.userId
    if (!userId) return null
    const result = await authClient.admin.listUsers({
      query: { filterField: 'id', filterValue: userId, filterOperator: 'eq', limit: 1 },
    })
    if (result.error) throw new Error(result.error.message ?? t('cms.failed_to_load_this_account'))
    const user = result.data.users[0]
    if (!user) throw new Error(t('cms.this_account_no_longer_exists'))
    return toPlatformUser(user)
  }),
])
const users = computed(() => page.value?.users ?? [])
const total = computed(() => page.value?.total ?? 0)
</script>
