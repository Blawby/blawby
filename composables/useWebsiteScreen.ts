import { websiteScreenEndpoint } from '~/shared/catalog-screen'
import { websiteSettingsKey } from '~/composables/useTenantPageDraft'

/** One website settings screen of the workspace in the route, and the refresh of the settings its Vue neighbours still hold. */
export function useWebsiteScreen(screen: string) {
  const slug = String(useRoute().params.org_slug)
  return { slug, endpoint: websiteScreenEndpoint(slug, screen), saved: () => refreshNuxtData(websiteSettingsKey(slug)) }
}
