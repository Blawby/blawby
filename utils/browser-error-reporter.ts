import { BROWSER_ERROR_PATH, errorChainForTelemetry, serializeBrowserErrorReport, type BrowserErrorReport, type BrowserErrorSource } from '../shared/error-telemetry'

export class BrowserErrorNotRecorded extends Error {
  constructor(cause: unknown) {
    super('Browser error was not recorded', { cause })
    this.name = 'BrowserErrorNotRecorded'
  }
}

async function recordBrowserError(report: BrowserErrorReport): Promise<void> {
  try {
    const response = await fetch(BROWSER_ERROR_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      body: serializeBrowserErrorReport(report),
      keepalive: true,
    })
    if (!response.ok) throw new Error(`Browser error collection was rejected (${response.status})`)
    const result: unknown = await response.json()
    if (!result || typeof result !== 'object' || Reflect.get(result, 'recorded') !== true || Reflect.get(result, 'event_id') !== report.event_id) {
      throw new Error('Browser error collection did not confirm the report')
    }
  } catch (error) {
    // The rejection remains visible in the browser; reporting it again would recurse.
    throw new BrowserErrorNotRecorded(error)
  }
}

export function reportBrowserError(error: unknown, source: BrowserErrorSource, context?: string): void {
  void recordBrowserError({
    event_id: crypto.randomUUID(),
    source,
    page_path: window.location.pathname,
    ...(context ? { context } : {}),
    error_chain: errorChainForTelemetry(error),
  })
}
