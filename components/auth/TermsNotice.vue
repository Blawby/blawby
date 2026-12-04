<template>
  <!-- Google and Apple create an account from either screen, so sign-in and sign-up both say what continuing agrees to (App Store guideline 1.2). -->
  <p class="text-center text-xs text-muted"> <i18n-t keypath="cms.by_continuing_you_agree_to_our_content_1_and_content_2" scope="global"><template #content_1><NuxtLink :to="policyUrl('terms')" external target="_blank" class="underline">{{ $t('cms.terms_of_service') }}</NuxtLink></template><template #content_2><NuxtLink :to="policyUrl('privacy')" external target="_blank" class="underline">{{ $t('cms.privacy_policy') }}</NuxtLink></template></i18n-t> </p>
</template>

<script setup lang="ts">
// The account is Blawby's, so its policies are the platform's, whichever site serves this page.
const platformDomain = String(useRuntimeConfig().public.platformDomain)
const policyUrl = (slug: string) => new URL(`/policies/${slug}`, platformDomain).toString()
</script>
