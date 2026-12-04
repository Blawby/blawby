import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'vite'

/** Expo's web entry is a React application embedded in the Vue dashboard shell. */
export function expoDashboard(): Plugin {
  const root = resolve(import.meta.dirname, '../apps/dashboard/src')
  const prefix = '\0blawby-expo-dashboard:'
  return {
    name: 'blawby-expo-dashboard-web',
    enforce: 'pre',
    resolveId(source) {
      if (source === '@blawby/dashboard/web') return prefix + 'mount.web.tsx'
      if (source === '@blawby/dashboard/ssr') return prefix + 'mount.server.tsx'
    },
    async load(source) {
      if (!source.startsWith(prefix)) return
      const entryName = source.slice(prefix.length)
      const entry = resolve(root, entryName)
      const result = await build({
        entryPoints: [entry], bundle: true, write: false, metafile: true, format: 'esm',
        ...(entryName === 'mount.web.tsx' ? { loader: { '.png': 'dataurl' } } : {}),
        platform: 'browser', target: 'es2022', jsx: 'automatic',
        conditions: ['browser'], alias: { 'react-native': 'react-native-web' },
        resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json'],
        define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV === 'production' ? 'production' : 'development') },
      })
      for (const input of Object.keys(result.metafile.inputs)) this.addWatchFile(resolve(input))
      return result.outputFiles[0]!.text
    },
  }
}
