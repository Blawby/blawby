<template>
  <div v-if="!screen.return_to" class="space-y-6">
    <template v-if="joined">
      <div>
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ joined.title }}</h1>
        <p class="mt-2 text-sm text-muted">{{ t('cms.invitation_link_options') }}</p>
      </div>
      <AuthAppleButton :label="t('cms.also_sign_in_apple')" :loading="linking === 'apple'" :disabled="linking !== null" @activate="link('apple')" />
      <AuthGoogleButton :label="t('cms.also_sign_in_google')" :loading="linking === 'google'" :disabled="linking !== null" @activate="link('google')" />
      <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
      <UButton :to="joined.destination" block size="lg" color="neutral" variant="ghost">{{ t('cms.invitation_later') }}</UButton>
    </template>

    <template v-else-if="screen.verification">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ screen.title }}</h1>
      <p class="text-sm text-muted">{{ sent ? screen.verification.sent : screen.verification.lead }}</p>
      <form class="space-y-4" @submit.prevent="sent ? confirmCode() : sendCode()">
        <UFormField v-if="sent" :label="screen.verification.code_label" name="otp">
          <UInput v-model="otp" class="w-full" autocomplete="one-time-code" inputmode="numeric" maxlength="6" />
        </UFormField>
        <UButton type="submit" block size="lg" :loading="busy" :disabled="!ready || (sent && !validCode)">
          {{ screen.verification.continue_label }}
        </UButton>
        <UButton v-if="sent" type="button" block color="neutral" variant="ghost" :disabled="busy || !ready" @click="sendCode">
          {{ screen.verification.resend_label }}
        </UButton>
      </form>
      <UButton :to="appUrl" external color="neutral" variant="link" block>{{ t(recovery ? 'cms.open_app_notification' : 'cms.open_app_invitation') }}</UButton>
    </template>

    <template v-else-if="screen.joined && !declined">
      <div>
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ screen.title }}</h1>
        <p class="mt-2 text-sm text-muted">{{ screen.lead }}</p>
      </div>
      <UButton block size="lg" :loading="busy" :disabled="!ready" @click="accept">{{ t('cms.accept_invitation') }}</UButton>
      <UButton block size="lg" color="neutral" variant="ghost" :disabled="busy || !ready" @click="decline">{{ t('cms.decline') }}</UButton>
      <UButton :to="appUrl" external color="neutral" variant="link" block>{{ t('cms.open_app_invitation') }}</UButton>
    </template>

    <div v-else-if="declined">
      <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('cms.invitation_declined') }}</h1>
      <p class="mt-2 text-sm text-muted">{{ t('cms.invitation_declined_description') }}</p>
    </div>

    <h1 v-else class="text-2xl font-semibold tracking-tight text-highlighted">{{ screen.title }}</h1>
    <UAlert v-if="failure && !joined" color="error" variant="soft" :description="failure" />
  </div>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { invitationScreenSchema, type InvitationScreen } from '~/shared/auth/invitation'

definePageMeta({ layout: 'access', auth: false, alias: ['/auth/team-notification/:invitation_id'] })
useResponseHeader('cache-control').value = 'private, no-store'
useResponseHeader('referrer-policy').value = 'no-referrer'

const route = useRoute()
const { t } = useI18n()
const recovery = route.path.startsWith('/auth/team-notification/')
useSeoMeta({ title: () => t(recovery ? 'cms.sign_in' : 'cms.accept_invitation_page_title'), robots: 'noindex, nofollow' })
const invitationId = String(route.params.invitation_id || '')
const id = encodeURIComponent(invitationId)
const invitationPath = recovery ? '/auth/team-notification/' + id : '/accept-invitation/' + id
const reference = recovery ? { delivery_ref: invitationId } : { invitation_id: invitationId }
const appUrl = 'krabiclaw://invitation?' + new URLSearchParams(recovery ? { delivery_ref: invitationId } : { id: invitationId }).toString()
const screen = await applicationFetch<InvitationScreen>('/api/account/invitation', {
  query: recovery ? { delivery_ref: invitationId } : { id: invitationId },
  validate: (value): value is InvitationScreen => invitationScreenSchema.safeParse(value).success,
})
if (screen.return_to) await navigateTo(screen.return_to, { external: true, replace: true, redirectCode: 302 })

const ready = ref(false)
onMounted(() => { ready.value = true })
const busy = ref(false)
const failure = ref<string | null>(null)
const declined = ref(false)
const joined = ref<{ title: string; destination: string } | null>(null)
const sent = ref(false)
const otp = ref('')
const validCode = computed(() => /^\d{6}$/.test(otp.value))
const linking = ref<'apple' | 'google' | null>(null)

async function step(operation: () => Promise<void>) {
  if (busy.value) return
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

const sendCode = () => step(async () => {
  const result = await authClient.$fetch('/email-otp/send-verification-otp', { method: 'POST', body: reference })
  if (result.error) throw new Error(t(result.error.status === 404 ? 'cms.invitation_unavailable' : 'cms.invitation_code_send_failed'))
  otp.value = ''
  sent.value = true
})

const confirmCode = () => step(async () => {
  if (!validCode.value) return
  const result = await authClient.$fetch('/sign-in/email-otp', { method: 'POST', body: { ...reference, otp: otp.value } })
  if (result.error) throw new Error(t(result.error.status === 404 ? 'cms.invitation_unavailable' : 'cms.invitation_code_confirm_failed'))
  await navigateTo(invitationPath, { external: true, replace: true })
})

const accept = () => step(async () => {
  const action = screen.rows.find(row => row.id === 'accept')?.action
  const destination = action?.kind === 'request' ? action.return_to : undefined
  if (!destination || !screen.joined) throw new Error(t('cms.invitation_accept_failed_period'))
  const { error } = await authClient.organization.acceptInvitation({ invitationId })
  if (error) throw new Error(t('cms.invitation_accept_failed_period'))
  joined.value = { title: screen.joined.title, destination }
})

const decline = () => step(async () => {
  const { error } = await authClient.organization.rejectInvitation({ invitationId })
  if (error) throw new Error(t('cms.invitation_decline_failed'))
  declined.value = true
})

// Better Auth returns to the joined workspace or shows a linking refusal in Login & security.
async function link(provider: 'apple' | 'google') {
  if (!joined.value) return
  linking.value = provider
  failure.value = null
  const callbackURL = '/dashboard/account/profile/login'
  try {
    const { error } = await authClient.linkSocial({ provider, callbackURL: joined.value.destination, errorCallbackURL: callbackURL })
    if (error) failure.value = t(error.status === 409 ? 'cms.invitation_provider_already_linked' : 'cms.that_sign_in_could_not_be_added')
  } catch {
    failure.value = t('cms.that_sign_in_could_not_be_added')
  } finally {
    linking.value = null
  }
}
</script>
