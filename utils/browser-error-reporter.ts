import { errorChainForTelemetry, type BrowserErrorSource } from '../shared/error-telemetry'
import { recordBrowserError } from '../shared/report-browser-error'

export function reportBrowserError(error: unknown, source: BrowserErrorSource, context?: string): void {
  void recordBrowserError({
    event_id: crypto.randomUUID(),
    source,
    page_path: window.location.pathname,
    ...(context ? { context } : {}),
    error_chain: errorChainForTelemetry(error),
  })
}
