import type { NuxtApp } from '#app'
import { ERROR_TELEMETRY_LIMITS, errorChainForTelemetry, type BrowserErrorSource } from '~/shared/error-telemetry'

import { BrowserErrorNotRecorded, recordBrowserError } from '~/shared/report-browser-error'

export function registerErrorTracking(nuxtApp: NuxtApp): void {
  const reported = new WeakSet<object>()
  const report = (error: unknown, source: BrowserErrorSource, context?: string) => {
    const objects: object[] = []
    let current = error
    while (current && typeof current === 'object' && !objects.includes(current) && objects.length < ERROR_TELEMETRY_LIMITS.depth) {
      if (current instanceof BrowserErrorNotRecorded || reported.has(current)) return
      objects.push(current)
      current = Reflect.get(current, 'cause')
    }
    for (const object of objects) reported.add(object)
    void recordBrowserError({
      event_id: crypto.randomUUID(),
      source,
      page_path: window.location.pathname,
      ...(context ? { context } : {}),
      error_chain: errorChainForTelemetry(error),
    })
  }

  nuxtApp.hook('app:error', error => report(error, 'app_error'))
  nuxtApp.hook('vue:error', (error, _instance, info) => report(error, 'vue_error', info))
  nuxtApp.hook('app:chunkError', ({ error }) => report(error, 'chunk_error'))
  window.addEventListener('error', event => report(event.error ?? event.message, 'browser_error'))
  window.addEventListener('unhandledrejection', event => report(event.reason, 'unhandled_rejection'))
}
