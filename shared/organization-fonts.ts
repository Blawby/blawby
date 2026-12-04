import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
// The site font presets: a design choice of heading and body families, kept in
// assets/css/font-presets.css. Thai, Vietnamese and Japanese text renders in any preset
// through the script fallbacks every stack ends with (assets/css/base.css).
export const organizationFontOptions = useMemoize((locale: string = 'en') => ([
  { value: 'default', label: platformText(locale, 'cms_metadata.registry.default_21b111') },
  { value: 'mali', label: platformText(locale, 'cms_metadata.registry.mali_ee5721') },
  { value: 'sarabun', label: platformText(locale, 'cms_metadata.registry.sarabun_37cd70') },
  { value: 'prompt', label: platformText(locale, 'cms_metadata.registry.prompt_5c3912') },
  { value: 'kanit', label: platformText(locale, 'cms_metadata.registry.kanit_with_sarabun_51f1d0') },
  { value: 'ibm-plex-sans-thai', label: platformText(locale, 'cms_metadata.registry.ibm_plex_sans_thai_ce9bbd') },
  { value: 'noto-serif-thai', label: platformText(locale, 'cms_metadata.registry.noto_serif_thai_with_noto_sans_thai_1ab934') },
  { value: 'inter', label: platformText(locale, 'cms_metadata.registry.inter_30a4a5') },
  { value: 'dm-sans', label: platformText(locale, 'cms_metadata.registry.dm_sans_9108fb') },
  { value: 'montserrat', label: platformText(locale, 'cms_metadata.registry.montserrat_127bcf') },
  { value: 'lora', label: platformText(locale, 'cms_metadata.registry.lora_3a5d51') },
  { value: 'playfair-display', label: platformText(locale, 'cms_metadata.registry.playfair_display_with_inter_e3edbb') },
  { value: 'cormorant-garamond', label: platformText(locale, 'cms_metadata.registry.cormorant_garamond_with_inter_0faa79') },
  { value: 'marcellus', label: platformText(locale, 'cms_metadata.registry.marcellus_with_inter_6e4340') },
] as const), { getKey: (locale: string = 'en') => locale })

export type OrganizationFontPreset = ReturnType<typeof organizationFontOptions>[number]['value']
export const ORGANIZATION_FONT_PRESETS = organizationFontOptions().map(option => option.value)

export function isOrganizationFontPreset(value: unknown): value is OrganizationFontPreset {
  return ORGANIZATION_FONT_PRESETS.includes(value as OrganizationFontPreset)
}

// An absent optional setting means the Default typography. Invalid
// stored values are errors, never arbitrary CSS or a substitute font choice.
export function resolveOrganizationFontPreset(value: unknown): OrganizationFontPreset {
  if (value === undefined) return 'default'
  if (!isOrganizationFontPreset(value)) throw new Error('Unsupported organization font preset')
  return value
}
