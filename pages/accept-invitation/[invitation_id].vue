<template>
  <div class="space-y-6">
    <PushAsk v-if="joined && askingPush" :title="t('cms.invitation_joined', { organization: joined.organizationName })" :lede="pushLede" @done="askingPush = false" />

    <template v-else-if="joined">
      <div>
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.invitation_joined', { organization: joined.organizationName }) }}</h1>
        <p class="mt-2 text-sm text-muted">{{ t('cms.invitation_link_social', { email: invitation?.email }) }}</p>
      </div>
      <AuthAppleButton :label="t('cms.also_sign_in_apple')" :loading="linking === 'apple'" :disabled="linking !== null" @activate="link('apple')" />
      <AuthGoogleButton :label="t('cms.also_sign_in_google')" :loading="linking === 'google'" :disabled="linking !== null" @activate="link('google')" />
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
      <UButton :to="joined.destination" block size="lg" color="neutral" variant="ghost">{{ t('cms.continue') }}</UButton>
    </template>

    <template v-else-if="invitation">
      <div>
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.invitation_join_organization', { organization: invitation.organizationName }) }}</h1>
        <p class="mt-2 text-sm text-muted">
          {{ t('cms.invitation_details', { organization: invitation.organizationName, role: roleLabel, email: invitation.email, expires: expiresOn }) }}
        </p>
      </div>

      <p class="text-sm text-muted">{{ t('cms.signed_in_as', { email: invitation.email }) }}</p>
      <UButton block size="lg" :loading="busy" :disabled="!ready" @click="accept">{{ t('cms.accept_invitation') }}</UButton>
      <UButton block size="lg" color="neutral" variant="ghost" :disabled="busy || !ready" @click="decline">{{ t('cms.decline') }}</UButton>
      <UButton :to="appUrl" external color="neutral" variant="link" block>{{ t('cms.open_app_invitation') }}</UButton>
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
    </template>

    <template v-else-if="!signedInEmail">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.join_workspace') }}</h1>
      <p class="text-sm text-muted">{{ t('cms.invitation_sign_in_or_create') }}</p>
      <UButton :to="loginUrl" block size="lg">{{ t('cms.sign_in') }}</UButton>
      <UButton :to="signupUrl" block size="lg" color="neutral" variant="outline">{{ t('guest_account.create') }}</UButton>
      <UButton :to="appUrl" external color="neutral" variant="link" block>{{ t('cms.open_app_invitation') }}</UButton>
    </template>

    <div v-else-if="declined">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.invitation_declined') }}</h1>
      <p class="mt-2 text-sm text-muted">{{ t('cms.invitation_declined_description') }}</p>
    </div>

    <div v-else-if="lookupError" class="space-y-3">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.invitation_unavailable') }}</h1>
      <p class="text-sm text-muted">{{ lookupError.message }}</p>
      <template v-if="lookupError.code === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION'">
        <p class="text-sm text-muted">{{ t('cms.invitation_wrong_account', { email: signedInEmail }) }}</p>
        <UButton block size="lg" :loading="busy" :disabled="!ready" @click="switchAccount">{{ t('cms.use_different_account') }}</UButton>
      </template>
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import PushAsk from '~/components/dashboard/PushAsk.vue'
import { notificationCategoryLabels } from '~/shared/notification-categories'
import { buildLoginUrl } from '~/shared/auth/return-target'
import { normalizeApiError } from '~/utils/api-clients'

definePageMeta({ layout: 'access', auth: false })
useResponseHeader('cache-control').value = 'private, no-store'

type Invitation = { email: string; organizationName: string; organizationSlug: string; role: string; expiresAt: string }

const route = useRoute()
const { t, locale } = useI18n()
useSeoMeta({ title: () => t('cms.accept_invitation_page_title'), robots: 'noindex, nofollow' })
const invitationId = String(route.params.invitation_id || '')
const invitationPath = '/accept-invitation/' + encodeURIComponent(invitationId)
const loginUrl = buildLoginUrl({ redirect: invitationPath })
const signupUrl = { path: '/signup', query: { redirect: invitationPath } }
const appUrl = 'krabiclaw://invitation?id=' + encodeURIComponent(invitationId)

const session = await applicationFetch<typeof authClient.$Infer.Session | null>('/api/auth/get-session', {
  validate: (value): value is typeof authClient.$Infer.Session | null => value === null || isRecord(value),
})
const signedInEmail = session && !session.user.isAnonymous ? session.user.email : null
const lookupError = ref<{ code: string; message: string } | null>(null)
const invitation = ref<Invitation | null>(null)
if (signedInEmail) {
  try {
    invitation.value = await applicationFetch<Invitation>('/api/auth/organization/get-invitation', {
      query: { id: invitationId },
      validate: (value): value is Invitation => isRecord(value) && typeof value.email === 'string'
        && typeof value.organizationName === 'string' && typeof value.organizationSlug === 'string'
        && typeof value.role === 'string' && typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt)),
    })
  } catch (error) {
    const { code, message } = normalizeApiError(error)
    lookupError.value = { code, message }
  }
}

const roleLabel = computed(() => invitation.value?.role === 'owner' ? t('cms.invitation_role_owner') : invitation.value?.role === 'admin' ? t('cms.invitation_role_admin') : t('cms.invitation_role_member'))
const expiresOn = computed(() => invitation.value
  ? new Date(invitation.value.expiresAt).toLocaleDateString(locale.value, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  : '')

const ready = ref(false)
onMounted(() => { ready.value = true })
const busy = ref(false)
const failure = ref<string | null>(null)
const declined = ref(false)
const joined = ref<{ organizationName: string; role: string; destination: string } | null>(null)
const pushLede = computed(() => {
  const labels = preferences.labels.value ?? notificationCategoryLabels([], locale.value)
  return joined.value?.role === 'member'
    ? t('cms.member_push_lede', { bookings: labels.reservations_bookings })
    : t('cms.owner_push_lede', { bookings: labels.reservations_bookings, messages: labels.messages })
})
const askingPush = ref(false)
const linking = ref<'apple' | 'google' | null>(null)
const pushSubscription = usePushSubscription()
const preferences = useNotificationPreferences(() => session?.user.id)

async function step(operation: () => Promise<void>) {
  busy.value = true
  failure.value = null
  try {
    await operation()
  } catch (error) {
    failure.value = getErrorMessage(error, t('cms.something_went_wrong_please_try_again'))
  } finally {
    busy.value = false
  }
}

const accept = () => step(async () => {
  const result = await authClient.organization.acceptInvitation({ invitationId })
  if (result.error) throw new Error(result.error.message || t('cms.invitation_accept_failed_period'))
  const member = result.data.member
  const organizationName = invitation.value!.organizationName
  const destination = member.role === 'member'
    ? `/dashboard/account/profile/calendar/${encodeURIComponent(member.organizationId)}`
    : '/dashboard/' + encodeURIComponent(invitation.value!.organizationSlug)
  // Joining has succeeded: a browser whose push state cannot be read is reported and not asked.
  await pushSubscription.refresh().catch(error => globalThis.reportError(error))
  if (pushSubscription.state.value.askable) {
    // Members hear about assigned work and their team conversations through their enabled channels.
    await preferences.load(true)
    askingPush.value = true
  }
  joined.value = { organizationName, role: member.role, destination }
})

const decline = () => step(async () => {
  const { error } = await authClient.organization.rejectInvitation({ invitationId })
  if (error) throw new Error(error.message || t('cms.invitation_decline_failed'))
  invitation.value = null
  declined.value = true
})

// Better Auth links the provider to this account and returns to Login & security,
// which also reports a refusal such as an Apple ID already signed in as another account.
async function link(provider: 'apple' | 'google') {
  linking.value = provider
  failure.value = null
  const callbackURL = '/dashboard/account/profile/login'
  const { error } = await authClient.linkSocial({ provider, callbackURL, errorCallbackURL: callbackURL })
  if (error) {
    failure.value = error.message || t('cms.that_sign_in_could_not_be_added')
    linking.value = null
  }
}

// Better Auth resolves with { error } rather than throwing. Unreported, a failed
// sign-out left this page looking like it had switched account while the
// original session was still the one the invitation would be accepted by.
const switchAccount = () => step(async () => {
  const { error } = await authClient.signOut()
  if (error) throw new Error(error.message || t('cms.could_not_sign_out_please_try_again'))
  await navigateTo(loginUrl, { external: true })
})
</script>
