<template>
  <div v-if="entry" class="space-y-8">
    <section class="space-y-2">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-dimmed">{{ $t('cms.email') }}</h2>
      <p class="text-sm text-muted">{{ $t('cms.subject_value_1', { value_1: entry.subject }) }}</p>
      <!--
        Sandboxed, because this is the real rendered message and it must not
        borrow the dashboard's styles or run anything.
      -->
      <iframe :srcdoc="entry.html" sandbox="" class="h-[70vh] w-full rounded-xl border border-default bg-white" :title="$t('cms.email_preview')" />
      <details class="text-sm text-muted">
        <summary class="cursor-pointer">{{ $t('cms.plain_text') }}</summary>
        <pre class="mt-2 whitespace-pre-wrap text-xs">{{ entry.text }}</pre>
      </details>
    </section>

    <section v-if="entry.whatsapp" class="space-y-2">
      <h2 class="text-sm font-semibold uppercase tracking-wide text-dimmed">{{ $t('cms.whatsapp') }}</h2>
      <p class="text-sm text-muted"><i18n-t keypath="cms.approved_template_content_1" scope="global"><template #content_1><code>{{ entry.whatsapp.template }}</code></template></i18n-t></p>
      <DashboardSurface :presentation="dashboardPresentation" as="div" class="text-sm whitespace-pre-line">{{ entry.whatsapp.text }}</DashboardSurface>
      <p class="text-xs text-dimmed"> {{ $t('cms.these_are_the_template_s_filled_slots_not_our_own_wording_meta') }} </p>
    </section>

    <DashboardSurface v-else :presentation="dashboardPresentation" class="text-sm text-muted"> {{ $t('cms.email_only_a_guest_has_no_account_and_no_number_we_may') }} </DashboardSurface>
  </div>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
const props = defineProps<{ id: string }>()
const { entries } = await useNotificationCatalog()
const entry = computed(() => entries.value.find(item => item.id === props.id))
</script>
