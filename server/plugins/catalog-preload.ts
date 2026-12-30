import { definePlugin } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'

// A page's language other than English is its own chunk (shared/platform-catalogs.browser.ts), which Nuxt would start downloading only after the
// entry has run. The HTML names it from the renderer's manifest so it downloads beside the entry.
const loadManifest = () => import('nuxt/precomputed').then(async ({ default: read }) => {
  const precomputed = typeof read === 'function' ? await read() : read
  if (!precomputed) throw new Error('The renderer has no precomputed client manifest')
  return precomputed
})
let manifest: ReturnType<typeof loadManifest> | undefined
const readManifest = () => manifest ??= loadManifest()
async function preloads(id: string): Promise<string> {
  const precomputed = await readManifest()
  const { app } = useRuntimeConfig()
  const href = (file: string) => `${(app.cdnURL || app.baseURL).replace(/\/$/, '')}${app.buildAssetsDir}${file}`
  const entry = precomputed.dependencies[precomputed.entrypoints[0]!]!.preload
  const dependencies = precomputed.dependencies[id]
  if (!dependencies) throw new Error(`The client manifest has no ${id}`)
  return Object.entries(dependencies.preload).filter(([key]) => !(key in entry)).map(([, resource]) => resource.module
    ? `<link rel="modulepreload" crossorigin href="${href(resource.file)}">`
    : `<link rel="preload" as="${resource.resourceType}" crossorigin href="${href(resource.file)}">`).join('')
}

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', async (html, { event }) => {
    // A server-rendered page's language is the one the i18n plugin rendered it in.
    const locale = event.context.application_locale as string | undefined
    if (!import.meta.dev && locale && locale !== 'en') html.head.push(await preloads(`i18n/catalogs/${locale}.json`))
  })
})
