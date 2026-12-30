import { definePlugin } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('cloudflare:queue', async ({ batch, env }) => {
    const { consumeEventBatch } = await import('~/server/cloudflare/queue-consumer')
    await consumeEventBatch(env as CloudflareEnv, batch)
  })
})
