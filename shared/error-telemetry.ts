export interface ErrorTelemetryEntry {
  name: string
  message: string
  code?: string
  status?: number
  stack?: string
  request_id?: string
  ray_id?: string
  /** The API path a failed request was for, without its query, so the report names what failed. */
  request_path?: string
}

export function responseStatus(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined
  const { statusCode, status } = cause as { statusCode?: unknown; status?: unknown }
  if (typeof statusCode === 'number') return statusCode
  return typeof status === 'number' ? status : undefined
}

export const REQUEST_PATH = /^\/api\/[^?#\s]{0,300}$/
export const ERROR_TELEMETRY_LIMITS = { depth: 4, name: 100, message: 1000, code: 100, stack: 4000 } as const
export const BROWSER_ERROR_PATH = '/api/browser-errors'
export const BROWSER_ERROR_LIMITS = { bodyBytes: 24 * 1024, pagePath: 2048, context: 200 } as const
export const BROWSER_ERROR_SOURCES = ['app_error', 'vue_error', 'chunk_error', 'browser_error', 'unhandled_rejection'] as const
export type BrowserErrorSource = typeof BROWSER_ERROR_SOURCES[number]
export interface BrowserErrorReport {
  event_id: string
  source: BrowserErrorSource
  page_path: string
  context?: string
  error_chain: ErrorTelemetryEntry[]
}

export const EXPO_ERROR_PLATFORMS = ['web', 'ios', 'android'] as const
export const EXPO_ERROR_PATHS = ['/', '/dashboard', '/sign-in', '/invitation'] as const
export const EXPO_ERROR_CONTEXTS = [
  'Expo Router error boundary', 'Dashboard screen', 'Rich text editor', 'Saved form completion',
  'Dashboard write', 'Dashboard background refresh', 'Dashboard connection', 'PDF viewer', 'CSV file picker',
  'Browser notification offer', 'Check browser notifications', 'Enable browser notifications', 'Disable browser notifications',
] as const
export interface ExpoErrorDiagnostic {
  kind: 'image_load_failure'
  surface: 'calendar' | 'catalog'
  resource_type: 'listing' | 'catalog_row'
  resource_id: string
  reason: string
}
export const EXPO_ERROR_NAMES = [
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'AbortError', 'AsyncRequireError', 'ZodError', '$ZodError',
  'InvalidPDFException', 'PasswordException', 'UnknownErrorException', 'ResponseException', 'FormatError',
] as const
const expoFrameLimit = 24
const expoFramePosition = String.raw`(?:main\.jsbundle|index\.android\.bundle|[a-f0-9]{32}\.js):\d{1,9}:\d{1,9}`
const expoFrame = new RegExp(String.raw`(?:^|[\s/()])(${expoFramePosition})`, 'g')
export const EXPO_ERROR_STACK = new RegExp(String.raw`^(?:${expoFramePosition}(?:\n|$)){1,${expoFrameLimit}}$`)
const expoWebFrame = /\/_expo\/static\/js\/web\/[\w.+-]+-([a-f0-9]{32}\.js:\d{1,9}:\d{1,9})/g
export interface ExpoErrorReport extends BrowserErrorReport {
  source: 'app_error'
  platform: typeof EXPO_ERROR_PLATFORMS[number]
  /** The web dashboard's own version. The apps leave it out: the collector reads their X-Blawby-App-Version. */
  app_version?: string
  page_path: typeof EXPO_ERROR_PATHS[number]
  context: typeof EXPO_ERROR_CONTEXTS[number]
  diagnostic?: ExpoErrorDiagnostic
}

/** One Expo error as the collector takes it: the screen family it happened under, the app's platform, and its redacted chain. */
export function expoErrorReport(error: unknown, context: ExpoErrorReport['context'], at: { event_id: string; platform: string; path: string }, diagnostic?: ExpoErrorDiagnostic): ExpoErrorReport {
  if (at.platform !== 'web' && at.platform !== 'ios' && at.platform !== 'android') throw new Error('Expo error reporting requires the application platform')
  const root = '/' + (at.path.split('/')[1] ?? '')
  return { event_id: at.event_id, source: 'app_error', page_path: EXPO_ERROR_PATHS.find(path => path === root) ?? '/', context, platform: at.platform,
    error_chain: errorChainForTelemetry(error, 'expo'),
    ...(diagnostic ? { diagnostic: { ...diagnostic, resource_id: redactErrorText(diagnostic.resource_id, 128), reason: redactErrorText(diagnostic.reason, 300) } } : {}) }
}

/** The collector's answer to a report: it recorded that event, or the report did not arrive. */
export function confirmErrorReport(result: unknown, eventId: string): void {
  if (!result || typeof result !== 'object' || Reflect.get(result, 'recorded') !== true || Reflect.get(result, 'event_id') !== eventId) throw new Error('Expo error collection did not confirm the report')
}

const truncationMarker = '…[truncated]'

export function redactErrorText(value: string, maxLength: number): string {
  const redacted = value
    .replace(/\b[rs]k_(?:test|live)_[A-Za-z0-9_*]+/g, '[key redacted]')
    .replace(/\bBearer\s+[^\s,"']+/gi, 'Bearer [redacted]')
    .replace(/\b(password|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1: [redacted]')
    .replace(/https?:\/\/[^\s<>"']+/gi, '[url redacted]')
    .replace(/\/[^\s<>"']*\?[^\s<>"']*/g, '[url redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email redacted]')
    .replace(/\nparams:[\s\S]*$/i, '\nparams: [redacted]')
  if (redacted.length <= maxLength) return redacted
  let head = redacted.slice(0, Math.max(0, maxLength - truncationMarker.length))
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1)
  return head + truncationMarker.slice(0, Math.max(0, maxLength))
}

export function serializeBrowserErrorReport(report: BrowserErrorReport): string {
  const bounded: BrowserErrorReport = {
    ...report,
    page_path: redactErrorText(report.page_path, BROWSER_ERROR_LIMITS.pagePath),
    ...(report.context ? { context: redactErrorText(report.context, BROWSER_ERROR_LIMITS.context) } : {}),
    error_chain: report.error_chain.map(entry => ({
      ...entry,
      name: redactErrorText(entry.name, ERROR_TELEMETRY_LIMITS.name),
      message: redactErrorText(entry.message, ERROR_TELEMETRY_LIMITS.message),
      ...(entry.code ? { code: redactErrorText(entry.code, ERROR_TELEMETRY_LIMITS.code) } : {}),
      ...(entry.stack ? { stack: redactErrorText(entry.stack, ERROR_TELEMETRY_LIMITS.stack) } : {}),
    })),
  }
  const encoder = new TextEncoder()
  let body = JSON.stringify(bounded)
  while (encoder.encode(body).byteLength > BROWSER_ERROR_LIMITS.bodyBytes) {
    let largest: { entry: ErrorTelemetryEntry, field: 'message' | 'stack', bytes: number } | undefined
    for (const entry of bounded.error_chain) {
      for (const field of ['message', 'stack'] as const) {
        const value = entry[field]
        if (!value || value.length <= truncationMarker.length) continue
        const bytes = encoder.encode(JSON.stringify(value)).byteLength
        if (!largest || bytes > largest.bytes) largest = { entry, field, bytes }
      }
    }
    if (!largest) throw new Error('Browser error report metadata exceeds the body limit')
    const value = largest.entry[largest.field]!
    largest.entry[largest.field] = redactErrorText(value, Math.max(truncationMarker.length, Math.floor(value.length / 2)))
    body = JSON.stringify(bounded)
  }
  return body
}

export function errorChainForTelemetry(error: unknown, format?: 'expo'): ErrorTelemetryEntry[] {
  const chain: ErrorTelemetryEntry[] = []
  const seen = new Set<unknown>()
  let current: unknown = error

  while ((chain.length === 0 || current != null) && !seen.has(current) && chain.length < ERROR_TELEMETRY_LIMITS.depth) {
    seen.add(current)
    const record = typeof current === 'object' || typeof current === 'function' ? current : null
    const statusMessage = record ? Reflect.get(record, 'statusMessage') : undefined
    const errorMessage = record ? Reflect.get(record, 'message') : undefined
    const name = record ? Reflect.get(record, 'name') : undefined
    const data = record ? Reflect.get(record, 'data') : undefined
    const code = record ? Reflect.get(record, 'code') ?? (data && typeof data === 'object' ? Reflect.get(data, 'code') : undefined) : undefined
    const status = responseStatus(record)
    const stack = record ? Reflect.get(record, 'stack') : undefined
    const requestId = record ? Reflect.get(record, 'requestId') ?? Reflect.get(record, 'request_id') : undefined
    const requestPath = record ? Reflect.get(record, 'requestPath') ?? Reflect.get(record, 'request_path') : undefined
    const response = record ? Reflect.get(record, 'response') : undefined
    const rayId = record ? Reflect.get(record, 'ray_id') ?? response?.headers?.get?.('cf-ray') : undefined
    const message = typeof statusMessage === 'string' && statusMessage.length > 0
      ? statusMessage
      : typeof errorMessage === 'string'
        ? errorMessage
        : record
          ? ''
          : String(current)
    const entry: ErrorTelemetryEntry = format === 'expo' ? {
      name: EXPO_ERROR_NAMES.find(known => known === name) ?? 'Error',
      message: '',
    } : {
      name: redactErrorText(typeof name === 'string' ? name : typeof current, ERROR_TELEMETRY_LIMITS.name),
      message: redactErrorText(message, ERROR_TELEMETRY_LIMITS.message),
    }
    if (format !== 'expo' && (typeof code === 'string' || typeof code === 'number')) {
      entry.code = redactErrorText(String(code), ERROR_TELEMETRY_LIMITS.code)
    }
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      entry.status = status
    }
    if (format === 'expo' && typeof stack === 'string' && EXPO_ERROR_STACK.test(stack)) {
      entry.stack = stack
    } else if (format === 'expo' && typeof stack === 'string') {
      // The first line is often the error message. Only bundle coordinates from subsequent frames leave the app.
      const firstFrame = stack.indexOf('\n')
      const positions = firstFrame < 0 ? '' : stack.slice(firstFrame + 1).replace(expoWebFrame, ' $1')
      const frames = Array.from(positions.matchAll(expoFrame), match => match[1])
      if (frames.length) entry.stack = frames.slice(0, expoFrameLimit).join('\n')
    } else if (typeof stack === 'string') {
      entry.stack = redactErrorText(stack, ERROR_TELEMETRY_LIMITS.stack)
    }
    if (typeof requestId === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(requestId)) entry.request_id = requestId
    if (typeof requestPath === 'string' && REQUEST_PATH.test(requestPath)) entry.request_path = requestPath
    if (typeof rayId === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(rayId)) entry.ray_id = rayId
    chain.push(entry)
    current = record ? Reflect.get(record, 'cause') : undefined
  }

  return chain
}

export function errorFromTelemetry(chain: readonly ErrorTelemetryEntry[]): Error {
  return chain.reduceRight<Error | undefined>((cause, entry) =>
    Object.assign(new Error(entry.message, cause ? { cause } : undefined), entry, { stack: entry.stack }), undefined)
    ?? new Error('Error telemetry contains no cause')
}

export function describeErrorForTelemetry(error: unknown, maxLength = 1000): string {
  const messages = errorChainForTelemetry(error)
    .map(entry => entry.message)
    .filter((message, index, all) => message && all.indexOf(message) === index)
  const combined = messages.join('\nCaused by: ') || 'Unknown error'
  if (combined.length <= maxLength) return combined

  const marker = '\n…[middle truncated]…\n'
  const available = Math.max(0, maxLength - marker.length)
  const headLength = Math.ceil(available / 2)
  return combined.slice(0, headLength) + marker + combined.slice(-Math.floor(available / 2))
}
