<template>
  <!-- A stay the business recorded edits its guest; a timed booking's guest gave their own details and reads them here. -->
  <DashboardLeafPanel
    v-if="snapshot"
    id="booking-guest"
    :title="$t('cms.guest')"
    :lead="snapshot.email ? undefined : $t('cms.add_the_guest_s_email_to_message_them_from_blawby')"
    :back-to="taskCountBackTo"
    desktop-cancel
    :saving="saving"
    :disabled="!dirty || !draft.name.trim()"
    :error="failure"
    @save="save"
  >
    <div class="space-y-5">
      <UFormField :label="$t('cms.name')" name="guest_name" required><UInput v-model="draft.name" :maxlength="200" autocomplete="name" :disabled="saving" class="w-full" /></UFormField>
      <UFormField :label="$t('cms.email')" name="guest_email" :hint="snapshot.email ? undefined : $t('cms.optional')"><UInput v-model="draft.email" type="email" :maxlength="254" autocomplete="email" :disabled="saving" class="w-full" /></UFormField>
      <UFormField :label="$t('cms.phone')" name="guest_phone" :hint="$t('cms.optional')"><UInput v-model="draft.phone" type="tel" placeholder="+66812345678" :maxlength="40" autocomplete="tel" :disabled="saving" class="w-full" /></UFormField>
    </div>
  </DashboardLeafPanel>
  <DashboardLeafPanel v-else id="booking-guest" :title="b.booking.value?.guest_name ?? ''" :back-to="taskCountBackTo" :footer="false">
    <div v-if="b.booking.value" class="space-y-6">
      <dl class="space-y-4">
        <div>
          <dt class="text-sm text-muted">{{ $t('cms.email') }}</dt>
          <dd class="mt-1 break-words text-highlighted">{{ b.booking.value.guest_email }}</dd>
        </div>
        <div v-if="b.booking.value.guest_phone">
          <dt class="text-sm text-muted">{{ $t('cms.phone') }}</dt>
          <dd class="mt-1 text-highlighted">{{ formatPhone(b.booking.value.guest_phone) }}</dd>
        </div>
      </dl>
      <div class="flex gap-3">
        <UButton :to="b.messageTo.value || undefined" :label="$t('cms.message')" icon="i-lucide-message-circle" color="neutral" variant="soft" :disabled="!b.messageTo.value" />
        <UButton :to="b.callTo.value || undefined" :label="$t('cms.call')" icon="i-lucide-phone" color="neutral" variant="soft" :disabled="!b.callTo.value" />
      </div>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { formatPhone } from '~/utils/phone'
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const b = inject(bookingEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const taskCountBackTo = computed(() => {
  if (route.name !== 'dashboard-org_slug-bookings-record_id-guest' || route.query.category !== 'task') return undefined
  return router.resolve({ name: 'dashboard-org_slug', params: { org_slug: route.params.org_slug }, query: route.query }).fullPath
})
const snapshot = b.stayGuest.guest.value
const draft = ref({ name: snapshot?.name ?? '', email: snapshot?.email ?? '', phone: snapshot?.phone ?? '' })
const dirty = computed(() => !!snapshot && (draft.value.name.trim() !== snapshot.name || draft.value.email.trim() !== (snapshot.email ?? '') || draft.value.phone.trim() !== (snapshot.phone ?? '')))
const saving = ref(false)
const failure = ref('')

async function save() {
  if (!snapshot || saving.value || !dirty.value) return
  saving.value = true
  failure.value = ''
  try {
    const backTo = taskCountBackTo.value ?? level.to.value
    if (!backTo) throw new Error(t('cms.the_reservation_is_no_longer_available'))
    await b.stayGuest.save({ version: snapshot.version, guest_name: draft.value.name.trim(), guest_email: draft.value.email.trim() || null, guest_phone: draft.value.phone.trim() || null })
    await navigateTo(backTo, { replace: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_guest_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}
</script>
