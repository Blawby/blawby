<template>
  <DashboardLeafPanel :id="`automatic-message-${concern}`" :title="concern === 'content' ? $t('cms.message') : $t('cms.when_it_is_sent')" :lead="concern === 'content' ? $t('cms.the_words_every_value_1_you_chose_it_for_receives_sent_on', { value_1: counterparty }) : $t('cms.send_this_message_automatically_for_the_offerings_you_select_using_each_value', { value_1: zone })" :saving="editor.saving.value" :disabled="editor.disabled.value" :save-label="editor.saveLabel.value" :error="editor.error.value" @cancel="editor.revert" @save="editor.save">
    <AutomaticMessageFields :concern="concern" />
  </DashboardLeafPanel>
</template>
<script setup lang="ts">


import { automaticMessageEditorKey } from '~/components/dashboard/AutomaticMessageEditorPage.vue'
import AutomaticMessageFields from '~/components/dashboard/AutomaticMessageFields.vue'
import { scheduleVocabulary } from '~/lib/components/workspace/messages/guest-messaging-client'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const value = String(route.params.concern)
if (!['content', 'schedule'].includes(value)) throw createError({ statusCode: 404, get statusMessage() { return t('cms.automatic_message_concern_not_found') } })
const concern = value as 'content' | 'schedule'
const editor = inject(automaticMessageEditorKey)!
const counterparty = computed(() => editor.vertical.value === 'service' ? resolveBookingPresentation('service', 'service', presentationLocale.value).counterpartyNoun : 'guest')
const zone = computed(() => scheduleVocabulary(editor.vertical.value).zone)
</script>
