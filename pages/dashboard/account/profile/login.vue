<template>
  <DashboardLeafPanel id="account-login" :title="$t('cms.login_security')" :footer="false">
    <div class="space-y-10">
      <section>
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.login') }}</h2>
        <div class="mt-2 divide-y divide-default">
          <div class="flex items-start justify-between gap-4 py-4">
            <div class="min-w-0">
              <p class="font-semibold text-highlighted">{{ $t('cms.email') }}</p>
              <p class="mt-1 truncate text-sm text-muted">{{ account.sessionData.value?.user?.email }}</p>
            </div>
            <UBadge v-if="account.sessionData.value?.user?.emailVerified" color="success" variant="subtle">{{ $t('cms.verified') }}</UBadge>
            <UBadge v-else color="warning" variant="subtle">{{ $t('cms.not_verified') }}</UBadge>
          </div>
          <div class="flex items-start justify-between gap-4 py-4">
            <div>
              <p class="font-semibold text-highlighted">{{ $t('cms.password') }}</p>
              <p class="mt-1 text-sm text-muted">{{ $t('cms.sent_to_your_email_as_a_reset_link') }}</p>
            </div>
            <NuxtLink to="/forgot-password" class="shrink-0 text-sm font-semibold text-highlighted underline underline-offset-4">{{ $t('cms.update') }}</NuxtLink>
          </div>
          <div v-for="provider in LOGIN_PROVIDERS" :key="provider.id" class="flex items-start justify-between gap-4 py-4">
            <div>
              <p class="font-semibold text-highlighted">{{ provider.label }}</p>
              <p class="mt-1 text-sm text-muted">{{ STATUS_LABELS[account.loginProviderStatus(provider.id)] }}</p>
            </div>
            <UButton
              v-if="account.loginProviderStatus(provider.id) === 'not-connected'"
              variant="link"
              color="neutral"
              :label="$t('cms.connect_value_1', { value_1: provider.label })"
              :loading="account.connectingProvider.value === provider.id"
              :disabled="account.connectingProvider.value !== null"
              @click="account.connectProvider(provider.id)"
            />
          </div>
        </div>
        <UAlert v-if="account.connectError.value" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="account.connectError.value" class="mt-3" />
      </section>

      <section>
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.device_history') }}</h2>
        <UAlert v-if="account.sessionsError.value" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="account.sessionsError.value" class="mt-3">
          <template v-if="account.sessionsRequireSignIn.value" #actions>
            <UButton color="neutral" variant="outline" :label="$t('cms.sign_in_again')" :loading="account.signingInAgain.value" @click="account.signInAgain" />
          </template>
        </UAlert>
        <div v-else class="mt-2 divide-y divide-default">
          <div v-for="device in account.sessions.value" :key="device.token" class="flex items-start justify-between gap-4 py-4">
            <div class="min-w-0">
              <p class="font-semibold text-highlighted">{{ account.describeDevice(device.userAgent) }}</p>
              <UBadge v-if="device.current" color="neutral" variant="subtle" size="sm" class="mt-1">{{ $t('cms.current_session') }}</UBadge>
              <p class="mt-1 text-sm text-muted">{{ device.ipAddress ? `${device.ipAddress} · ` : '' }}{{ account.formatExactDateTime(device.updatedAt, { includeTime: true }) }}</p>
            </div>
            <UButton
              v-if="!device.current"
              variant="link"
              color="neutral"
              :label="$t('cms.log_out')"
              :loading="account.revoking.value === device.token"
              @click="account.revokeDevice(device.token)"
            />
          </div>
        </div>
      </section>

      <section>
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.delete_account') }}</h2>
        <div class="mt-3 space-y-4">
          <p class="text-sm text-muted">{{ $t('cms.permanently_deletes_your_account_and_the_cards_you_saved_with_businesses_businesses') }}</p>
          <p v-if="account.loginProviderStatus('apple') !== 'not-connected'" class="text-sm text-muted"> <i18n-t keypath="cms.if_you_use_sign_in_with_apple_after_deleting_your_blawby_account" scope="global"><template #content_1><a href="https://support.apple.com/en-us/102571" target="_blank" rel="noopener noreferrer" class="underline">{{ $t('cms.remove_blawby_from_sign_in_with_apple_in_your_apple_account_settings') }}</a></template></i18n-t> </p>
          <UAlert v-if="account.deleteError.value" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="account.deleteError.value" />
          <UFormField :label="$t('cms.type_delete_to_confirm')">
            <UInput v-model="account.deleteConfirmText.value" :placeholder="$t('cms.delete_65daeb')" :disabled="account.deleting.value" class="w-full" />
          </UFormField>
          <UButton color="error" variant="soft" :label="$t('cms.delete_account')" :disabled="account.deleteConfirmText.value !== 'DELETE'" :loading="account.deleting.value" @click="account.confirmDeleteAccount" />
        </div>
      </section>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { accountEditorKey, LOGIN_PROVIDERS } from '~/components/dashboard/AccountProfilePage.vue'
const { t } = useI18n()


const STATUS_LABELS = { get 'connected'() { return t('cms.connected') }, get 'not-connected'() { return t('cms.not_connected') }, get 'error'() { return t('cms.could_not_be_checked') } } as const

definePageMeta({ layout: 'dashboard' })

const account = inject(accountEditorKey)!
</script>
