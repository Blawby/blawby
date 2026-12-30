import type { HTTPEvent } from 'nitro/h3'
import { beginTranscriptMetrics, flushRequestMetrics, getRequestDataMetrics } from '~/server/utils/request-metrics'
import { definePlugin } from 'nitro';

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('request', beginTranscriptMetrics)
  nitroApp.hooks.hook('response', async (response, event: HTTPEvent) => {
    await flushRequestMetrics(event, response)
    // A write names the events it announced: the tab that made it has read what they announce.
    const { announced } = getRequestDataMetrics(event)
    if (announced.length) response.headers.set('x-announced-events', announced.join(','))
  })
})
