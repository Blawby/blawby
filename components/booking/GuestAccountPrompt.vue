<template>
  <!--
    A guest's interaction belongs to this business's site; the account that
    gathers every business's bookings, messages and receipts is on the platform,
    where the email they used joins its records to it once verified.
  -->
  <aside class="border-t border-default pt-8 text-left">
    <p class="mb-3 font-semibold text-default">{{ t(`${words}.title`) }}</p>
    <p class="text-sm leading-relaxed text-muted">{{ email ? t(`${words}.body_email`, { email }) : t(`${words}.body`) }}</p>
    <div class="mt-6 flex flex-wrap items-center gap-4">
      <UButton :to="guestAccountUrl(platformDomain, '/signup', email)" external :label="t('guest_account.create')" />
      <ULink :to="guestAccountUrl(platformDomain, '/login', email)" external class="text-sm text-muted underline">{{ t('guest_account.sign_in') }}</ULink>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { guestAccountUrl } from '~/shared/guest-account'
import { isLegalPractice } from '~/utils/site-routing'

defineProps<{ email?: string | null }>()
const { t } = useI18n()
// A law practice's clients keep consultations, not bookings.
const words = isLegalPractice(useTenantOrganization().organization.vertical) ? 'guest_account.consultation' : 'guest_account'
const platformDomain = useRuntimeConfig().public.platformDomain
</script>
