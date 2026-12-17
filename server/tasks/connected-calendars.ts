import type { CloudflareEnv } from '~/server/utils/auth'
import { refreshConnectedCalendars } from '~/server/domain/stay-connected-calendars'
import { defineScheduledTask } from '~/server/utils/scheduled-task'

export default defineScheduledTask({
  meta: { name: 'connected-calendars', description: 'Read connected stay calendars' },
  async run({ context }) {
    const env = (context as { cloudflare: { env: CloudflareEnv } }).cloudflare.env
    if (!env.DB) throw new Error('Connected calendars require D1')
    await refreshConnectedCalendars(env.DB, env)
    return { result: 'refreshed' }
  },
})
