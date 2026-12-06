import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'vite'

/** The Expo dashboard as the web dashboard: its browser entry, and the entry the Worker renders the first paint with. */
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
      // A server render never draws a PDF page or a map, and the Worker parses every byte of its script at startup: pdf.js and maplibre are in the browser's
      // bundle only, and the locale catalogs are the server's own copy, not a second one inside this bundle.
      const server = this.environment.config.consumer === 'server'
      const result = await build({
        entryPoints: [entry], bundle: true, write: false, metafile: true, format: 'esm',
        loader: { '.png': 'dataurl' },
        plugins: server ? [{ name: 'browser-only-libraries', setup(esbuild) {
          esbuild.onResolve({ filter: /\/pdfjs$|^maplibre-gl$/ }, args => ({ path: args.path, namespace: 'browser-only' }))
          esbuild.onResolve({ filter: /\/platform-locales$/ }, () => ({ path: '~/shared/platform-locales', external: true }))
          esbuild.onLoad({ filter: /.*/, namespace: 'browser-only' }, args => ({ contents: `const run = () => { throw new Error('${args.path} runs in the browser.') }\nexport const getDocument = run\nexport default { Map: run, NavigationControl: run, Marker: run }`, loader: 'js' }))
        } }] : [],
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
