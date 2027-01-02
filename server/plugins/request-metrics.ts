import { beginTranscriptMetrics, flushRequestMetrics } from '~/server/utils/request-metrics'
import { definePlugin } from 'nitro';

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('request', beginTranscriptMetrics)
  nitroApp.hooks.hook('response', (response, event) => flushRequestMetrics(event, response))
})
