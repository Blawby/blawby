<template>
  <div class="min-h-screen flex items-center justify-center bg-default px-6 py-12" :class="organization ? `${organization.site.slug}-theme` : 'platform-theme'" :style="paletteStyle" :data-font-preset="fontPreset">
    <div class="w-full max-w-sm text-center">
      <div v-if="organization" class="mb-6 flex justify-center">
        <SiteLogo :alt="organization.name" size="md" loading="eager">
          <span class="text-xl font-bold text-default">
            {{ organization.name }}
          </span>
        </SiteLogo>
      </div>

      <img :src="getErrorIllustration(error)" width="112" height="112" alt="" class="mx-auto mb-4 size-28 object-contain">
      <p v-if="errorStatusCode < 500" class="text-sm font-medium text-dimmed uppercase tracking-[0.18em] mb-2">
        {{ t('error_page.status', { status: errorStatusCode }) }}
      </p>
      <h1 class="text-2xl font-bold text-default tracking-tight mb-2">
        {{ t(isNotFound ? 'error_page.not_found_title' : isGone ? 'error_page.gone_title' : isLocked ? 'error_page.locked_title' : 'error_page.failed_title') }}
      </h1>
      <p class="text-sm text-muted mb-8">
        {{ t(isNotFound ? 'error_page.not_found_body' : isGone ? 'error_page.gone_body' : 'error_page.failed_body') }}
      </p>

      <div class="flex flex-col items-center gap-4">
        <button v-if="isFailed" type="button" class="inline-flex items-center justify-center rounded-full bg-action px-5 py-3 text-sm font-semibold text-on-action transition hover:opacity-90 cursor-pointer" @click="reload">
          {{ t('checkout_state.try_again') }}
        </button>
        <button
          v-if="organization"
          type="button"
          :class="isFailed ? 'text-sm font-medium text-default underline cursor-pointer' : 'inline-flex items-center justify-center rounded-full bg-action px-5 py-3 text-sm font-semibold text-on-action transition hover:opacity-90 cursor-pointer'"
          @click="clearError({ redirect: localePath('/') })"
        >
          {{ t('error_page.home') }}
        </button>
      </div>
    </div>
    <!-- Nuxt renders this page outside app.vue, so the notice that grants
         analytics and offers Reject has to be mounted here as well: a visitor
         whose first page is a 404 was otherwise never granted and never asked. -->
    <ZarazConsentNotice v-if="organization" />
  </div>
</template>

<script setup lang="ts">
import { getErrorIllustration } from '~/utils/errors'
import { buildTenantHeadLinks } from '~/utils/tenant-head'
import { publicSurfaceStylesheetForRequest } from '~/utils/public-surface-hints'
import type { TenantContext } from '~/composables/useTenantOrganization'
import { splitLocalePrefix } from '~/utils/tenant-locale-path'

interface PublicError {
  statusCode?: number
  status?: number
  tenantContext?: TenantContext
}

const props = defineProps<{ error: PublicError }>()

const errorStatusCode = computed(() => props.error.statusCode ?? props.error.status ?? 500)
const isNotFound = computed(() => errorStatusCode.value === 404)
const isGone = computed(() => errorStatusCode.value === 410)
const isLocked = computed(() => errorStatusCode.value === 403)
const isFailed = computed(() => !isNotFound.value && !isGone.value && !isLocked.value)
// The document itself again, at the address it has: a payment link's claim is in its fragment.
const reload = () => window.location.reload()

// An unknown host has no organization. Error rendering must not invoke the
// strict context used by a resolved public site. Nuxt's native error payload
// retains the already resolved identity of a known site, including hydration.
const tenantContext = useState<TenantContext | undefined>('tenant-context', () => props.error.tenantContext)
// The original error has reached the reporter. Replace the page payload rather than mutating the reported error.
const payloadError = useError()
let presented: PublicError | undefined
watch(() => props.error, (error) => {
  if (error === presented) return
  presented = {
    status: error.statusCode ?? error.status ?? 500,
    ...tenantContext.value && { tenantContext: tenantContext.value },
  }
  // Nuxt also accepts plain error documents from its SSR renderer.
  payloadError.value = presented as NonNullable<typeof payloadError.value>
}, { immediate: true })

const organization = tenantContext.value?.organization
const isPlatform = organization?.site.slug === 'platform'
const { fontPreset, paletteStyle } = usePublicSiteBrand(organization ?? null)
const route = useRoute()

// The language of an error is the URL's prefix when the site publishes it, else the site's own. It is decided here, so
// the server's render and the browser's are the same page.
const publicLocale = useState<string>('public-locale', () => 'en')
const { t, localePath } = useI18n()
if (organization) {
  const prefix = splitLocalePrefix(route.path).localeSegment
  publicLocale.value = prefix && organization.published_locales.includes(prefix) ? prefix : organization.source_locale
  useState<string | null>('public-source-locale').value = organization.source_locale
  await useNuxtApp().$setAppLocale(publicLocale.value)
}

// Nuxt renders this page outside the layout system, so the surface CSS a layout
// would import never loads and production served the error page in Times with
// no tokens at all. Dev hid it, because Vite injects every stylesheet there.
// The surface is resolved rather than hardcoded, since tenant sites 404 through
// this same component and must not be handed the platform sheet.
const surfaceStylesheet = organization
  ? publicSurfaceStylesheetForRequest({
      pathname: route.path,
      tenantType: isPlatform ? 'platform' : 'tenant',
      themeId: organization.theme_id,
      vertical: organization.vertical,
    })
  : '/_nuxt/surfaces/platform.css'


useHead(() => ({
  htmlAttrs: { lang: publicLocale.value },
  link: [
    ...(surfaceStylesheet ? [{ rel: 'stylesheet' as const, href: surfaceStylesheet }] : []),
    ...buildTenantHeadLinks({
      isPlatform,
      organizationMedia: organization?.media,
    }),
  ],
}))
</script>
