import fs from 'node:fs'
import path from 'node:path'
import type { ExpoConfig } from 'expo/config'
import english from '../../i18n/locales/en.ts'
import { withEarlierAppScenes } from './plugins/earlier-app-scenes.ts'

// The stores read the OS permission explanations from the app bundle, so they are the one wording the app carries itself, in every catalog language.
const catalogs = path.join(__dirname, '../../i18n/catalogs')
function text(catalog: Record<string, string>, key: string, file: string) {
  const value = catalog[key]
  if (!value) throw new Error(`${file} has no ${key}`)
  return value
}
const permissions = (photos: string, camera: string, location: string) => ({ ios: { NSPhotoLibraryUsageDescription: photos, NSCameraUsageDescription: camera, NSLocationWhenInUseUsageDescription: location } })
const locales = Object.fromEntries([
  ['en', permissions(english.cms.permission_photos, english.cms.permission_camera, english.cms.permission_location)],
  ...fs.readdirSync(catalogs).filter(file => file.endsWith('.json')).map((file) => {
    const catalog = JSON.parse(fs.readFileSync(path.join(catalogs, file), 'utf8')) as Record<string, string>
    return [file.slice(0, -'.json'.length), permissions(text(catalog, 'cms.permission_photos', file), text(catalog, 'cms.permission_camera', file), text(catalog, 'cms.permission_location', file))]
  }),
])

// EAS Build supplies Firebase's Android config as the GOOGLE_SERVICES_JSON file variable; a local build without it has no FCM push.
const googleServicesFile = process.env.GOOGLE_SERVICES_JSON
const invitationHost = /^https:\/\/((?:staging\.)?blawby\.com)\/?$/.exec(process.env.EXPO_PUBLIC_API_BASE_URL ?? '')?.[1]

export default (): ExpoConfig => withEarlierAppScenes({
  name: 'Blawby',
  slug: 'blawby',
  owner: 'blawby',
  scheme: ['blawby', 'krabiclaw'],
  version: '2.0.0',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  locales,
  ios: {
    bundleIdentifier: 'com.krabiclaw.app',
    supportsTablet: true,
    usesAppleSignIn: true,
    associatedDomains: ['applinks:blawby.com', 'applinks:staging.blawby.com'],
    infoPlist: { CFBundleAllowMixedLocalizations: true, ITSAppUsesNonExemptEncryption: false },
  },
  android: {
    package: 'com.blawby.app',
    // Expo's template asks to draw over other apps, for its development overlay.
    blockedPermissions: ['android.permission.SYSTEM_ALERT_WINDOW'],
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', monochromeImage: './assets/adaptive-icon.png', backgroundColor: '#1F2547' },
    ...(googleServicesFile ? { googleServicesFile } : {}),
    intentFilters: [{
      action: 'VIEW',
      autoVerify: true,
      data: [
        { scheme: 'https', host: 'blawby.com', pathPrefix: '/dashboard' },
        { scheme: 'https', host: 'staging.blawby.com', pathPrefix: '/dashboard' },
      ],
      category: ['BROWSABLE', 'DEFAULT'],
    }, ...invitationHost ? [{
      action: 'VIEW',
      autoVerify: true,
      data: { scheme: 'https', host: invitationHost, pathPrefix: '/accept-invitation/' },
      category: ['BROWSABLE', 'DEFAULT'],
    }] : []],
  },
  plugins: [
    'expo-router',
    // Use the source containing the iOS placeholder reuse fix from react-native#59195.
    ['expo-build-properties', { ios: { buildReactNativeFromSource: true } }],
    ['expo-secure-store', { faceIDPermission: false }],
    'expo-font',
    'expo-localization',
    ['expo-location', {
      locationWhenInUsePermission: english.cms.permission_location,
      locationAlwaysAndWhenInUsePermission: false, locationAlwaysPermission: false, locationFullAccuracyPermission: false, motionUsagePermission: false,
    }],
    'expo-notifications',
    ['expo-splash-screen', { image: './assets/splash-icon.png', backgroundColor: '#1F2547', imageWidth: 200 }],
    'expo-apple-authentication',
    '@maplibre/maplibre-react-native',
    ['expo-image-picker', { photosPermission: english.cms.permission_photos, cameraPermission: english.cms.permission_camera, microphonePermission: false }],
  ],
  experiments: { typedRoutes: true, chunking: { mode: 'granular' } },
  extra: { eas: { projectId: '7c7e4a1f-4222-4958-92a8-845936964210' } },
  web: { output: 'single', bundler: 'metro' },
})
