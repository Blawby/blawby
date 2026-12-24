import { enqueueReservationWebhooks } from '~/server/domain/reservation-webhooks'
import type { CloudflareEnv } from '~/server/utils/auth'
import { defineScheduledTask } from '~/server/utils/scheduled-task'

export default defineScheduledTask({
  meta: { name: 'reservation-webhooks', description: 'Send captured reservation events to Cloudflare Queues' },
  async run({ context }) {
    const { env } = (context as { cloudflare: { env: CloudflareEnv } }).cloudflare
    return { result: await enqueueReservationWebhooks(env) }
  },
})
