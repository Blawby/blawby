<template>
  <DashboardLeafPanel
    v-if="snapshot"
    id="booking-private-note"
    :title="$t('cms.private_note')"
    :lead="$t('cms.only_your_team_can_see_this_note')"
    desktop-cancel
    :saving="saving"
    :disabled="!dirty || draft.length > noteLimit"
    :error="failure"
    @save="save"
  >
    <UTextarea
      v-model="draft"
      :aria-label="$t('cms.private_note')"
      :placeholder="$t('cms.add_a_note_for_your_team')"
      :rows="5"
      :maxlength="noteLimit"
      :disabled="saving"
      class="w-full"
    />
    <p class="mt-2 text-right text-sm text-muted">{{ draft.length }}/{{ noteLimit }}</p>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import { getErrorMessage, showNotFound } from '~/utils/errors'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const editor = inject(bookingEditorKey, null)
const level = useRouteLevel()
const snapshot = editor?.note.value ?? null
if (!snapshot) showNotFound('This reservation has no private note editor')

const noteLimit = 2000
const draft = ref(snapshot?.text ?? '')
const dirty = computed(() => draft.value.trim() !== snapshot?.text.trim())
const saving = ref(false)
const failure = ref('')

async function save() {
  if (!editor || !snapshot || saving.value || !dirty.value || draft.value.length > noteLimit) return
  saving.value = true
  failure.value = ''
  try {
    const backTo = level.to.value
    if (!backTo || editor.note.value?.id !== snapshot.id) throw new Error(t('cms.the_reservation_is_no_longer_available'))
    await editor.savePrivateNote({ id: snapshot.id, version: snapshot.version, text: draft.value })
    await navigateTo(backTo, { replace: true })
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.the_private_note_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}
</script>
