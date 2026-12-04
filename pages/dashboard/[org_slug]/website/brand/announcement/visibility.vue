<template>
  <DashboardLeafPanel
    id="organization-announcement-visibility"
    :title="$t('cms.show_announcement')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? editor.validationMessage.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <div class="space-y-6">
      <SettingRow
        v-model="editor.form.announcementEnabled"
        :label="$t('cms.show_announcement')"
        :description="$t('cms.an_alert_shown_to_visitors_on_your_website')"
      />

      <template v-if="editor.form.announcementEnabled">
        <UFormField :label="$t('cms.display_format')">
          <URadioGroup
            v-model="editor.form.announcementFormat"
            :items="formatItems"
            variant="card"
            class="w-full"
          />
        </UFormField>

        <SettingRow
          v-model="editor.form.announcementDismissible"
          :label="$t('cms.stay_closed_once_a_visitor_closes_it')"
          :description="editor.form.announcementFormat === 'banner' ? $t('cms.whether_visitors_can_close_the_banner_turn_off_to_keep_it_permanently') : $t('cms.whether_a_visitor_who_closes_it_will_not_be_shown_it_again')"
        />
      </template>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!

const formatItems = [
  {
    value: 'banner',
    get label() { return t('cms.top_banner') },
    get description() { return t('cms.a_bar_across_the_top_of_your_website') },
  },
  {
    value: 'modal',
    get label() { return t('cms.popup_modal') },
    get description() { return t('cms.a_centered_dialog_over_page_content') },
  },
]
</script>
