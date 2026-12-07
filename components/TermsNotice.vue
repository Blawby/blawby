<template>
  <!-- Unified policy notice used once per user journey (auth, checkout, bookings, memberships, inquiries). -->
  <p class="text-center text-xs text-muted leading-relaxed">
    <i18n-t keypath="cms.by_continuing_you_agree_to_our_content_1_and_content_2" scope="global">
      <template #content_1>
        <NuxtLink :to="policyUrl('terms')" :external="scope === 'platform'" target="_blank" class="underline">{{ $t('cms.terms_of_service') }}</NuxtLink>
      </template>
      <template #content_2>
        <NuxtLink :to="policyUrl('privacy')" :external="scope === 'platform'" target="_blank" class="underline">{{ $t('cms.privacy_policy') }}</NuxtLink>
      </template>
    </i18n-t>
  </p>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  /** 'platform' links to Blawby's policies (auth); 'site' links to the tenant site's policies. */
  scope?: 'site' | 'platform'
}>(), {
  scope: 'site',
})

const { localePath } = useI18n()
const platformDomain = String(useRuntimeConfig().public.platformDomain)
const policyUrl = (slug: 'terms' | 'privacy') =>
  props.scope === 'platform'
    ? new URL(`/policies/${slug}`, platformDomain).toString()
    : localePath(`/policies/${slug}`)
</script>
