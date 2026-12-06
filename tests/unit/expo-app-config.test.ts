import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import defineConfig from '../../apps/blawby/app.config.ts'
import { PLATFORM_LOCALES, validateBundledPlatformLocales } from '../../shared/platform-locales.ts'

test('apps/blawby/app.config.ts localizes OS permission strings across all platform locales and wires store packaging', () => {
  validateBundledPlatformLocales()

  const previous = process.env.GOOGLE_SERVICES_JSON
  try {
    delete process.env.GOOGLE_SERVICES_JSON
    const config = defineConfig({ projectRoot: path.resolve('apps/blawby') })

    assert.equal(config.ios?.bundleIdentifier, 'com.krabiclaw.app')
    assert.equal(config.android?.package, 'com.blawby.app')
    assert.equal(config.ios?.infoPlist?.CFBundleAllowMixedLocalizations, true)
    assert.equal(config.icon, './assets/icon.png')
    assert.equal(config.android?.adaptiveIcon?.foregroundImage, './assets/adaptive-icon.png')
    assert.equal(config.android?.adaptiveIcon?.monochromeImage, './assets/adaptive-icon.png')
    assert.equal(config.android?.googleServicesFile, undefined)

    const imagePicker = config.plugins?.find(entry => Array.isArray(entry) && entry[0] === 'expo-image-picker')
    assert.ok(Array.isArray(imagePicker), 'expo-image-picker plugin must be configured')
    assert.equal(imagePicker[1]?.microphonePermission, false)
    assert.equal(imagePicker[1]?.photosPermission, 'Choose photos to add to your business.')
    assert.equal(imagePicker[1]?.cameraPermission, 'Take photos to add to your business.')

    const secureStore = config.plugins?.find(entry => Array.isArray(entry) && entry[0] === 'expo-secure-store')
    assert.ok(Array.isArray(secureStore), 'expo-secure-store plugin must disable unused Face ID permission')
    assert.equal(secureStore[1]?.faceIDPermission, false)

    const splashPlugin = config.plugins?.find(entry => Array.isArray(entry) && entry[0] === 'expo-splash-screen')
    assert.ok(Array.isArray(splashPlugin), 'expo-splash-screen plugin must be configured')
    assert.equal(splashPlugin[1]?.image, './assets/splash-icon.png')

    assert.ok(config.locales, 'locales must be populated')
    assert.equal(Object.keys(config.locales).length, PLATFORM_LOCALES.length)

    const en = config.locales.en as { ios: Record<string, string> }
    for (const { locale } of PLATFORM_LOCALES) {
      const entry = config.locales[locale] as { ios?: Record<string, string> } | undefined
      assert.ok(entry?.ios, `missing iOS locale entry for ${locale}`)
      assert.ok(entry.ios.NSPhotoLibraryUsageDescription, `${locale} missing NSPhotoLibraryUsageDescription`)
      assert.ok(entry.ios.NSCameraUsageDescription, `${locale} missing NSCameraUsageDescription`)
      assert.equal(entry.ios.NSMicrophoneUsageDescription, undefined)
      if (locale !== 'en') {
        assert.notEqual(entry.ios.NSPhotoLibraryUsageDescription, en.ios.NSPhotoLibraryUsageDescription)
        assert.notEqual(entry.ios.NSCameraUsageDescription, en.ios.NSCameraUsageDescription)
      }
    }

    process.env.GOOGLE_SERVICES_JSON = '/eas/secrets/google-services.json'
    const withFirebase = defineConfig({ projectRoot: path.resolve('apps/blawby') })
    assert.equal(withFirebase.android?.googleServicesFile, '/eas/secrets/google-services.json')
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_SERVICES_JSON
    else process.env.GOOGLE_SERVICES_JSON = previous
  }
})
