const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)

// zod re-exports all of its locales as `z.locales`, and its own modules import that barrel as a namespace, so Metro keeps every one. Nothing reads
// `z.locales`; zod's schemas take English from `locales/en.js` directly, which this leaves alone.
config.resolver.resolveRequest = (context, moduleName, platform) =>
  moduleName === '../locales/index.js' && /[\\/]zod[\\/]v4[\\/]/.test(context.originModulePath)
    ? { type: 'empty' }
    : context.resolveRequest(context, moduleName, platform)

module.exports = config
