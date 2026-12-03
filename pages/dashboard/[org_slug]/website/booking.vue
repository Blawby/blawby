<template>
  <DashboardLeafPanel
    v-if="panelTitle"
    id="organization-website-booking"
    :title="panelTitle"
    :saving="editor.saving.value"
    :footer="editor.lodgingBookingChoices.value.length > 0 || editor.consultationChoices.value.length > 0"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <template v-if="vertical === 'lodging'">
      <LodgingBookingChoices
        v-if="editor.lodgingBookingChoices.value.length"
        v-model="editor.form.stay_confirmation_mode"
        :choices="editor.lodgingBookingChoices.value"
        :label="panelTitle"
      />

      <DashboardSurface
        :as="NuxtLink"
        :presentation="dashboardPresentation"
        :to="payoutPath"
        class="mt-6 flex items-center justify-between gap-4"
      >
        <div>
          <p class="font-semibold text-highlighted">{{ $t('cms.how_you_get_paid') }}</p>
          <p class="text-sm text-muted">{{ $t('cms.manage_your_stripe_account_and_payouts') }}</p>
        </div>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </DashboardSurface>
    </template>

    <URadioGroup
      v-else-if="editor.consultationChoices.value.length && editor.form.consultation_mode"
      v-model="editor.form.consultation_mode"
      :items="editor.consultationChoices.value"
      :aria-label="panelTitle"
      variant="card"
    />

    <!-- Chevron Row: Intake Questions -->
    <div class="mt-8 border-t border-default pt-6">
      <DashboardSurface
        :as="NuxtLink"
        :presentation="dashboardPresentation"
        :to="questionsPath"
        class="flex items-center justify-between transition group"
        data-testid="booking-intake-questions-link"
      >
        <div class="space-y-0.5">
          <div class="font-semibold text-sm sm:text-base text-highlighted transition"> {{ $t('cms.intake_questions') }} </div>
          <div class="text-xs sm:text-sm text-muted">
            {{ questionsSummary }}
          </div>
        </div>
        <UIcon name="i-lucide-chevron-right" class="size-5 text-muted group-hover:text-highlighted group-hover:translate-x-0.5 transition" />
      </DashboardSurface>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">


import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import LodgingBookingChoices from '~/lib/components/workspace/settings/LodgingBookingChoices.vue'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'
import { formQuestionsSummary } from '~/utils/form-question-editing'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()

const NuxtLink = resolveComponent('NuxtLink')

definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!
const route = useRoute()

const vertical = computed(() => editor.vertical.value)

const panelTitle = computed(() => editor.bookingTitle.value)

const payoutPath = computed(() => `/dashboard/${route.params.org_slug}/payments/payout-method`)
const questionsPath = computed(() => `/dashboard/${route.params.org_slug}/website/inquiry-form`)

const questionsSummary = computed(() => {
  const list = editor.inquiryQuestions.value
  if (!list || list.length === 0) return t('cms.no_custom_questions_contact_fields_only')
  return formQuestionsSummary(list, presentationLocale.value)
})
</script>
