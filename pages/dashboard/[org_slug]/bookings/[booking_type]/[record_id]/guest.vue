<template>
  <!-- A stay the business recorded edits its guest; a timed booking's guest gave their own details and reads them here. -->
  <DashboardLeafPanel
    v-if="snapshot"
    id="booking-guest"
    title="Guest"
    :lead="snapshot.email ? undefined : 'Add the guest’s email to message them from Blawby.'"
    desktop-cancel
    :saving="saving"
    :disabled="!dirty || !draft.name.trim()"
    :error="failure"
    @save="save"
  >
    <div class="space-y-5">
      <UFormField label="Name" name="guest_name" required><UInput v-model="draft.name" :maxlength="200" autocomplete="name" :disabled="saving" class="w-full" /></UFormField>
      <UFormField label="Email" name="guest_email" :hint="snapshot.email ? undefined : 'Optional'"><UInput v-model="draft.email" type="email" :maxlength="254" autocomplete="email" :disabled="saving" class="w-full" /></UFormField>
      <UFormField label="Phone" name="guest_phone" hint="Optional"><UInput v-model="draft.phone" type="tel" placeholder="+66812345678" :maxlength="40" autocomplete="tel" :disabled="saving" class="w-full" /></UFormField>
    </div>
  </DashboardLeafPanel>
  <DashboardLeafPanel v-else id="booking-guest" :title="b.booking.value?.guest_name ?? ''" :footer="false">
    <div v-if="b.booking.value" class="space-y-6">
      <dl class="space-y-4">
        <div>
          <dt class="text-sm text-muted">Email</dt>
          <dd class="mt-1 break-words text-highlighted">{{ b.booking.value.guest_email }}</dd>
        </div>
        <div v-if="b.booking.value.guest_phone">
          <dt class="text-sm text-muted">Phone</dt>
          <dd class="mt-1 text-highlighted">{{ formatPhone(b.booking.value.guest_phone) }}</dd>
        </div>
      </dl>
      <div class="flex gap-3">
        <UButton :to="b.messageTo.value || undefined" label="Message" icon="i-lucide-message-circle" color="neutral" variant="soft" :disabled="!b.messageTo.value" />
        <UButton :to="b.callTo.value || undefined" label="Call" icon="i-lucide-phone" color="neutral" variant="soft" :disabled="!b.callTo.value" />
      </div>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { formatPhone } from '~/utils/phone'
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { getErrorMessage } from '~/utils/errors'

definePageMeta({ layout: 'dashboard' })

const b = inject(bookingEditorKey)!
const level = useRouteLevel()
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
    const backTo = level.to.value
    if (!backTo) throw new Error('The reservation is no longer available')
    await b.stayGuest.save({ version: snapshot.version, guest_name: draft.value.name.trim(), guest_email: draft.value.email.trim() || null, guest_phone: draft.value.phone.trim() || null })
    await navigateTo(backTo, { replace: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, 'The guest could not be saved')
  } finally {
    saving.value = false
  }
}
</script>
