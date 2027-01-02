import type { SocialImageSource } from '~/utils/social-metadata'
import type { OrganizationFontPreset } from '~/shared/organization-fonts'
import type { SitePalette } from '~/shared/site-palette'
import type { SiteLogo } from '~/shared/media-placement-contract'
import type { PublicSiteDefinition } from '~/utils/site-routing'
import type { SiteRecipe } from '~/shared/site-recipe'
import type { PaymentAccount } from '~/utils/stripe-client'

export type { SiteRecipe }

export interface TenantContext {
  organization: TenantOrganizationInfo
  previewAuthorized: boolean
}


export interface TenantOrganizationInfo {
  id: string
  subdomain: string
  name: string
  theme_id: string
  vertical: string
  /** The year where the business is, as the server rendered it: a browser elsewhere must not work out its own. */
  copyright_year: number
  /** The Stripe account the business is paid on, once it can take payments. */
  payments: PaymentAccount | null
  source_locale: string
  /** Translated languages the site publishes. */
  published_locales: string[]
  /** Languages Blawby's privacy policy is published in, besides its own. */
  platform_privacy_locales: string[]
  site: PublicSiteDefinition
  fontPreset: OrganizationFontPreset
  palette: SitePalette | null
  recipe?: SiteRecipe
  logos: SiteLogo[]
  brand_description: string | null
  media: Array<{ asset_id: string; slot: string; public_url: string | null; thumbnail_url: string | null; kind: string; mime_type: string | null }>
  social_image: SocialImageSource | null
  social_profiles: Array<{ network: 'facebook' | 'instagram'; url: string }>
  policies: Array<'privacy' | 'terms' | 'acceptable-use'>
}

// The rendering organization is resolved once from the request host and travels
// with the Nuxt payload so hydration reads the same public identity as SSR.
export const useTenantOrganization = (): TenantContext => {
  const event = useRequestEvent()
  const tenantContext = useState<TenantContext>('tenant-context', () => {
    if (!event?.context.organization) {
      throw createError({ statusCode: 500, statusMessage: 'Tenant context unavailable', fatal: true })
    }
    return {
      organization: event.context.organization as TenantOrganizationInfo,
      previewAuthorized: event.context.previewAuthorized === true,
    }
  })
  if (!tenantContext.value) {
    throw createError({ statusCode: 500, statusMessage: 'Tenant context unavailable', fatal: true })
  }
  return tenantContext.value
}
