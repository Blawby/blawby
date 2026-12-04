<template>
  <DashboardLeafPanel
    id="organization-font"
    :title="$t('cms.website_font')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <UFormField :label="$t('cms.website_font')">
      <USelect v-model="editor.form.font_preset" :items="editor.fontChoices.value" value-key="value" label-key="label" class="w-full" />
    </UFormField>
    <DashboardSurface :presentation="dashboardPresentation" class="mt-6 space-y-3 leading-relaxed" :data-font-template="editor.theme.value" :data-font-preset="editor.form.font_preset" data-testid="site-font-preview">
      <p lang="en" class="font-[family-name:var(--font-heading)] [font-weight:var(--font-heading-weight)] text-3xl">{{ $t('cms.welcome_123') }}</p>
      <p lang="th" class="font-[family-name:var(--font-heading)] [font-weight:var(--font-heading-weight)] text-3xl">ยินดีต้อนรับ · ๑๒๓</p>
      <p lang="en" class="font-sans text-base">{{ $t('cms.book_a_table_browse_the_menu_or_send_us_a_message') }}</p>
      <p lang="th" class="font-sans text-base">จองโต๊ะ ดูเมนู หรือส่งข้อความถึงเรา</p>
    </DashboardSurface>
    <UAlert v-if="editor.validationMessage.value" class="mt-6" color="error" variant="soft" :description="editor.validationMessage.value" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!
</script>

<style>
@import "~/assets/css/font-presets.css";
</style>
