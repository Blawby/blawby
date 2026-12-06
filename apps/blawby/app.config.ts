import fs from 'node:fs'
import path from 'node:path'
import type { ConfigContext, ExpoConfig } from 'expo/config'
import english from '../../i18n/locales/en.ts'

type PermissionStrings = {
  NSPhotoLibraryUsageDescription: string
  NSCameraUsageDescription: string
}

function appDirectory(projectRoot?: string): string {
  if (projectRoot) return projectRoot
  if (typeof __dirname === 'string') return __dirname
  return path.resolve(process.cwd(), 'apps/blawby')
}

function requiredPermission(catalog: Record<string, unknown>, key: string, locale: string): string {
  const value = catalog[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Locale catalog "${locale}" is missing required permission string "${key}"`)
  }
  return value
}

function loadLocalizedPermissions(appDir: string): Record<string, { ios: PermissionStrings }> {
  const catalogsDir = path.resolve(appDir, '../../i18n/catalogs')
  const locales: Record<string, { ios: PermissionStrings }> = {
    en: {
      ios: {
        NSPhotoLibraryUsageDescription: english.cms.permission_photos,
        NSCameraUsageDescription: english.cms.permission_camera,
      },
    },
  }

  for (const file of fs.readdirSync(catalogsDir).filter(name => name.endsWith('.json')).sort()) {
    const locale = file.slice(0, -'.json'.length)
    const catalog = JSON.parse(fs.readFileSync(path.join(catalogsDir, file), 'utf8')) as Record<string, unknown>
    locales[locale] = {
      ios: {
        NSPhotoLibraryUsageDescription: requiredPermission(catalog, 'cms.permission_photos', locale),
        NSCameraUsageDescription: requiredPermission(catalog, 'cms.permission_camera', locale),
      },
    }
  }

  return locales
}

export default function defineConfig(context?: Partial<ConfigContext>): ExpoConfig {
  const appDir = appDirectory(context?.projectRoot)
  const locales = loadLocalizedPermissions(appDir)
  const localGoogleServices = path.join(appDir, 'google-services.json')
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON?.trim()
    || (fs.existsSync(localGoogleServices) ? './google-services.json' : undefined)

  return {
    name: 'Blawby',
    slug: 'blawby',
    scheme: ['blawby', 'krabiclaw'],
    version: '2.0.0',
    userInterfaceStyle: 'automatic',
    icon: './assets/icon.png',
    backgroundColor: '#1F2547',
    locales,
    ios: {
      bundleIdentifier: 'com.krabiclaw.app',
      supportsTablet: true,
      usesAppleSignIn: true,
      associatedDomains: [
        'applinks:blawby.com',
        'applinks:staging.blawby.com',
      ],
      infoPlist: {
        CFBundleAllowMixedLocalizations: true,
      },
    },
    android: {
      package: 'com.blawby.app',
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        monochromeImage: './assets/adaptive-icon.png',
        backgroundColor: '#1F2547',
      },
      ...(googleServicesFile ? { googleServicesFile } : {}),
      intentFilters: [
        {
          action: 'VIEW',
          autoVerify: true,
          data: [
            {
              scheme: 'https',
              host: 'blawby.com',
              pathPrefix: '/dashboard',
            },
            {
              scheme: 'https',
              host: 'staging.blawby.com',
              pathPrefix: '/dashboard',
            },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    plugins: [
      'expo-router',
      [
        'expo-secure-store',
        {
          faceIDPermission: false,
        },
      ],
      'expo-font',
      'expo-localization',
      'expo-notifications',
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          backgroundColor: '#1F2547',
          imageWidth: 200,
        },
      ],
      'expo-apple-authentication',
      '@maplibre/maplibre-react-native',
      [
        'expo-image-picker',
        {
          photosPermission: english.cms.permission_photos,
          cameraPermission: english.cms.permission_camera,
          microphonePermission: false,
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
  }
}
