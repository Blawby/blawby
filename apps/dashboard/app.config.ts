import type { ExpoConfig } from 'expo/config'

/** The profile that built the app decides which APNs environment its device tokens belong to and which server it signs in to. */
export default ({ config }: { config: ExpoConfig }): ExpoConfig => {
  const profile = process.env.EAS_BUILD_PROFILE
  return {
    ...config,
    extra: {
      ...config.extra,
      eas: { projectId: '7c7e4a1f-4222-4958-92a8-845936964210' },
      apiBaseUrl: process.env.EXPO_PUBLIC_API_URL ?? (profile === 'production' ? 'https://blawby.com' : 'https://staging.blawby.com'),
      pushEnvironment: profile === 'production' || profile === 'preview' ? 'production' : 'sandbox',
    },
  }
}
