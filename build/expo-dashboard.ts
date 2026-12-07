import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Plugin } from 'vite'

const WEB_EXTENSIONS = ['.web.tsx', '.web.ts', '.web.js']

/**
 * The Expo dashboard as the web dashboard: React Native resolves to react-native-web and a module's `.web` file wins, as Metro does for web.
 * Vite bundles it with the app, so its dynamic imports (pdf.js, MapLibre) are their own chunks and the modules it shares with the app are loaded once.
 */
export function expoDashboard(): Plugin {
  const source = resolve(import.meta.dirname, '../apps/dashboard/src')
  return {
    name: 'blawby-expo-dashboard-web',
    enforce: 'pre',
    config: () => ({ resolve: { alias: [{ find: /^react-native(?=\/|$)/, replacement: 'react-native-web' }] } }),
    resolveId(id, importer) {
      if (id === '@blawby/dashboard/web') return resolve(source, 'mount.web.tsx')
      if (!importer || !id.startsWith('.') || !(importer.startsWith(source) || importer.includes('/node_modules/'))) return
      const base = resolve(dirname(importer.split('?')[0]!), id)
      for (const extension of WEB_EXTENSIONS) if (existsSync(base + extension)) return base + extension
    },
  }
}
