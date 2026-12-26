<template>
  <UApp :locale="uiLocale">
  <div class="min-h-screen bg-default flex items-center justify-center px-6 py-12">
    <main class="w-full max-w-md">
      <img v-if="!oauthViewHasMark" src="/platform/blawby.svg" alt="Blawby" width="40" height="40" class="mb-5 rounded-lg">
      <slot />
      <UFormField v-if="!oauthView" :label="t('legal.language')" name="application-language" class="mt-8">
        <USelect
          :model-value="locale"
          :items="locales"
          value-key="code"
          label-key="name"
          :aria-label="t('legal.language')"
          class="w-full"
          data-testid="application-language"
          @update:model-value="setLocale"
        />
      </UFormField>
    </main>
  </div>
  </UApp>
</template>

<script setup lang="ts">
import '~/assets/css/platform-app-entry.css'

const route = useRoute()
const { t, locale, uiLocale, locales, setLocale } = useI18n()
// OAuth screens follow the browser's language (plugins/i18n.ts); a switcher there only distracts from the grant.
const oauthView = computed(() => route.path.startsWith('/oauth/'))
// /oauth/login and /oauth/consent show the requesting app beside Blawby (AuthOAuthClientPairing) in place of the mark.
const oauthViewHasMark = computed(() => route.path === '/oauth/login' || route.path === '/oauth/consent')

// The stable surface file is written by `nuxt build`; under `nuxt dev` Vite serves
// the imported entry itself, so the link exists only in built output.
useHead(() => ({
  htmlAttrs: { lang: locale.value },
  link: import.meta.dev ? [] : [{ rel: 'stylesheet', href: '/_nuxt/surfaces/platform-app.css' }],
}))
</script>
