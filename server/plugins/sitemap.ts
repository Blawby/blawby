import { definePlugin } from 'nitro'

export default definePlugin((nitroApp) => {
  // Runtime endpoint sources are intentionally discarded. They are fetched as
  // synthetic internal requests, which do not inherit the original tenant
  // context or Cloudflare bindings. The input hook below works on the real
  // sitemap request event and can query the correct tenant database directly.
  nitroApp.hooks.hook('sitemap:sources', (ctx) => {
    ctx.sources = []
  })
  // The sitemap's reads load with the first sitemap request rather than in every isolate's startup.
  nitroApp.hooks.hook('sitemap:input', async (ctx) => {
    const { readSitemapInput } = await import('~/server/utils/sitemap')
    await readSitemapInput(ctx)
  })
})
