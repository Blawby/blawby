<template>
  <div class="space-y-4">
    <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t(isLease ? 'cms.lease_ready' : 'cms.join_conversation') }}</h1>
    <template v-if="isLease">
      <p class="text-sm text-muted">{{ t('cms.lease_ready_intro') }}</p>
      <UButton :label="t('cms.lease_open_conversation')" block size="lg" :loading="accepting" @click="acceptLease" />
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
      <UButton v-if="failure && signedIn" :label="t('cms.sign_out')" block color="neutral" variant="outline" :disabled="accepting" @click="switchAccount" />
    </template>
    <UAlert v-else-if="isInviteReturn && !loadedInvite" color="neutral" :title="t('cms.checking_account')" />
    <UAlert v-else-if="!token" color="error" :title="t('cms.invitation_incomplete')" />
    <UAlert v-else-if="session.isPending" color="neutral" :title="t('cms.checking_account')" />
    <UAlert v-else-if="session.error" color="error" :title="t('cms.account_load_failed')" :description="session.error.message" />
    <template v-else-if="!signedIn">
      <p class="text-sm text-muted">{{ t('cms.invitation_sign_in_email') }}</p>
      <UButton :to="loginUrl" block size="lg">{{ t('cms.sign_in') }}</UButton>
      <UButton :to="signupUrl" block size="lg" color="neutral" variant="outline">{{ t('guest_account.create') }}</UButton>
    </template>
    <template v-else>
      <p class="text-sm text-muted">{{ t('cms.invitation_signed_in_email', { email: session.data?.user.email }) }}</p>
      <UButton :label="t('cms.accept_invitation')" block size="lg" :loading="accepting" @click="accept" />
      <UButton :label="t('cms.use_different_account')" block size="lg" color="neutral" variant="outline" :disabled="accepting" @click="switchAccount" />
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { buildLoginUrl } from '~/shared/auth/return-target'
import { getErrorMessage } from '~/utils/errors'

const { t } = useI18n()

definePageMeta({ layout: 'access', auth: false })
useResponseHeader('cache-control').value = 'private, no-store'
useResponseHeader('referrer-policy').value = 'no-referrer'
useSeoMeta({ title: () => t('cms.join_conversation_page_title'), robots: 'noindex, nofollow' })

const route = useRoute()
const session = authClient.useSession()
const isLease = computed(() => route.query.lease === '1')
const leaseToken = computed(() => route.hash.slice(1))
const isInviteReturn = computed(() => route.query.invite === '1')
const storedInvite = ref('')
const loadedInvite = ref(false)
// Creating an account finishes from the verification email, which opens another tab: the token waits in this browser, never in the return address.
const inviteStorageKey = 'blawby.conversation-invitation'
const token = computed(() => route.hash.slice(1) || (typeof route.query.token === 'string' ? route.query.token : '') || storedInvite.value)
const redirect = '/messages/invite?invite=1'
onMounted(() => {
  if (!isLease.value) {
    if (token.value) localStorage.setItem(inviteStorageKey, token.value)
    else if (isInviteReturn.value) storedInvite.value = localStorage.getItem(inviteStorageKey) ?? ''
  }
  loadedInvite.value = true
})
const loginUrl = computed(() => buildLoginUrl({ redirect }))
const signupUrl = computed(() => ({ path: '/signup', query: { redirect } }))
const signedIn = computed(() => Boolean(session.value.data?.user && !session.value.data.user.isAnonymous))
const accepting = ref(false)
const failure = ref<string | null>(null)

async function acceptLease() {
  accepting.value = true
  failure.value = null
  try {
    const result = await applicationFetch('/api/messages/invites/lease', {
      method: 'POST', body: { token: leaseToken.value },
      validate: (value): value is { to: string } => isRecord(value) && typeof value.to === 'string' && value.to.startsWith('/dashboard/account/messages/'),
    })
    await navigateTo(result.to, { replace: true, external: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.lease_invitation_unavailable'))
  } finally {
    accepting.value = false
  }
}

async function accept() {
  accepting.value = true
  failure.value = null
  try {
    const result = await applicationFetch('/api/messages/invites/accept', {
      method: 'POST', body: { token: token.value },
      validate: (value): value is { conversation_id: string; organization_id: string } =>
        isRecord(value) && typeof value.conversation_id === 'string' && value.conversation_id !== '' && typeof value.organization_id === 'string',
    })
    localStorage.removeItem(inviteStorageKey)
    // A full load: the account's own workspace starts from the session that just joined.
    await navigateTo(`/dashboard/account/messages/${encodeURIComponent(result.conversation_id)}`, { replace: true, external: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.invitation_accept_failed'))
  } finally {
    accepting.value = false
  }
}

async function switchAccount() {
  failure.value = null
  try {
    const { error } = await authClient.signOut()
    if (error) throw new Error(error.message || t('cms.sign_out_failed'))
    if (isLease.value) return
    await navigateTo(loginUrl.value, { external: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.sign_out_failed'))
  }
}
</script>
