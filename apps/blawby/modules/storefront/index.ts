import { requireNativeModule } from 'expo'

/** The App Store storefront's country ("USA"), or null when this session has none. iOS only. */
export function storefrontCountry(): Promise<string | null> {
  return requireNativeModule<{ countryCode(): Promise<string | null> }>('Storefront').countryCode()
}
