import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'vite'

/** Expo's web entry is a React application embedded in the Vue dashboard shell. */
export function expoDashboard(): Plugin {
  const entry = resolve(import.meta.dirname, '../apps/dashboard/src/mount.web.tsx')
  const id = '\0blawby-expo-dashboard-web'
  return {
    name: 'blawby-expo-dashboard-web',
    enforce: 'pre',
    resolveId(source) { if (source === '@blawby/dashboard/web') return id },
    async load(source) {
      if (source !== id) return
      const result = await build({
        entryPoints: [entry], bundle: true, write: false, metafile: true, format: 'esm',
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
