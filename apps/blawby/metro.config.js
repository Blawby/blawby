const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)

// zod re-exports all of its locales as `z.locales`, and its own modules import that barrel as a namespace, so Metro keeps every one. Nothing reads
// `z.locales`; zod's schemas take English from `locales/en.js` directly, which this leaves alone. zod's core also re-exports its ahead-of-time
// compiler, which zod means an app to carry only when it imports `zod/compile`: Expo reads zod's `sideEffects` entry for that file as every
// `compile.js`, keeps the compiler, and from it takes each contract to have side effects, so none could load when first used (below).
const zodBarrels = new Set(['../locales/index.js', './compile.js'])
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (zodBarrels.has(moduleName) && /[\\/]zod[\\/]v4[\\/]/.test(context.originModulePath)) return { type: 'empty' }
  if (platform === 'web') {
    // Toast uses only the tab bar height context. Resolve the same context without the navigator barrel.
    if (moduleName === '../react-navigation/bottom-tabs' && /[\\/]expo-router[\\/]build[\\/]views[\\/]Toast\.js$/.test(context.originModulePath)) {
      moduleName += '/utils/BottomTabBarHeightContext'
    }
    // React Native Web uses the same normalizeColor export as the router. Use React Native's installed copy on web.
    if (moduleName === '@react-native/normalize-colors' && /[\\/]react-native-web[\\/]/.test(context.originModulePath)) {
      moduleName = require.resolve(moduleName, { paths: [require.resolve('react-native/package.json')] })
    }
  }
  return context.resolveRequest(context, moduleName, platform)
}

// The app's one stylesheet, MapLibre's, is a file the map links when it first draws (apps/dashboard/src/catalog/Pin.web.tsx). As source, Expo would put it
// in every page's head, blocking the first paint of screens that have no map.
config.resolver.sourceExts = config.resolver.sourceExts.filter(ext => ext !== 'css')
config.resolver.assetExts.push('css')

// The browser runs a module when what it imported from it is first used, not when the module importing it loads: a contract's schemas are built by
// the first document the app reads, after the page's own documents are drawn. The apps load as before.
// https://metrobundler.dev/docs/configuration/#gettransformoptions
config.transformer.getTransformOptions = async (_entryPoints, { platform }) => ({
  transform: { experimentalImportSupport: true, inlineRequires: platform === 'web' },
})

module.exports = config
