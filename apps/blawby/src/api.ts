import { useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { apiPath, networkFetch, Said } from '@blawby/dashboard/host'
import { apiBaseUrl, requestInit } from './auth'

function readScope() {
  let resume!: () => void
  const resumed = new Promise<void>(resolve => { resume = resolve })
  return { controller: new AbortController(), resumed, resume }
}

// End the page's reads together, including responses still streaming.
let pageReads = Platform.OS === 'web' && typeof window !== 'undefined' ? readScope() : undefined
if (pageReads) {
  window.addEventListener('pagehide', (event) => {
    // A page entering the back-forward cache can resume its reads when restored.
    if (!event.persisted) pageReads?.controller.abort()
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && pageReads?.controller.signal.aborted) window.location.reload()
  })
}

/** Pause the browser's reads before ending its session. A refusal resumes them and a successful session end leaves the page. */
export async function endSession(end: () => Promise<unknown>, leave: () => Promise<void>): Promise<void> {
  const reads = pageReads
  reads?.controller.abort()
  try { await end() } catch (error) {
    if (reads) {
      pageReads = readScope()
      reads.resume()
    }
    throw error
  }
  await leave()
}

/** The events this device's writes announced, until the platform takes them as read (`changed`). */
export const announced: string[] = []

// A write's events can reach the socket before the screen that wrote has taken its response as read (`changed`): an event is judged as this
// device's own only once no write is unanswered and the writer has acted on its answer.
let writing = 0
const judging = new Set<() => void>()
export function afterWrites(judge: () => void) { if (writing) judging.add(judge); else judge() }
function answered() {
  setTimeout(() => {
    if (--writing) return
    for (const judge of [...judging]) judge()
    judging.clear()
  }, 0)
}

// Usage events wait for the reads the reader is waiting for: beside one, both queue at the database.
let reading = 0
const afterReading = new Set<() => void>()
export function afterReads(run: () => void) { if (reading) afterReading.add(run); else run() }
async function read(path: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low') {
  reading++
  try { return await answer(path, 'GET', body, json, signal, priority) } finally {
    if (!--reading) {
      for (const run of afterReading) run()
      afterReading.clear()
    }
  }
}

// The server stopped supporting this version of the app: every request is refused until it is updated.
let updateRequired = false
const versions = new Set<() => void>()
export const useUpdateRequired = () => useSyncExternalStore(fn => { versions.add(fn); return () => { versions.delete(fn) } }, () => updateRequired)

/** A request to Blawby's API with this device's session (`requestInit`); a refusal throws with the server's message, its status and the body key it names as `field`. */
export async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low'): Promise<unknown> {
  if (method === 'GET') {
    while (pageReads) {
      const reads = pageReads
      const pageSignal = reads.controller.signal
      if (!pageSignal.aborted) {
        signal?.throwIfAborted()
        const readSignal = signal ? AbortSignal.any([signal, pageSignal]) : pageSignal
        try {
          const value = await read(path, body, json, readSignal, priority)
          if (!pageSignal.aborted) return value
        } catch (cause) {
          if (!pageSignal.aborted) throw cause
        }
      }
      // The departing page has no answer for these reads. Only a refused session end reopens them.
      await reads.resumed
    }
    return read(path, body, json, signal, priority)
  }
  writing++
  try { return await answer(path, method, body, json, signal) } finally { answered() }
}

async function answer(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low'): Promise<unknown> {
  const init = await requestInit()
  const response = await networkFetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials, ...(priority && { priority }),
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  const responseDetails = {
    statusCode: response.status, requestId: response.headers.get('x-request-id'), requestPath: path.split('?')[0], worded: false, writeResponse: method !== 'GET',
  }
  if (!response.ok) {
    const failure: Error & typeof responseDetails & { field?: string; financial_approval_url?: string; code?: string; data?: Record<string, unknown> } = Object.assign(new Error(`No refusal sentence in HTTP ${response.status}`), responseDetails)
    if (isJson) {
      const value = await response.json().catch((cause: unknown) => { throw Object.assign(failure, { cause }) }) as { message?: unknown; error?: unknown; code?: unknown; field?: unknown; data?: { code?: unknown; field?: unknown; financial_approval_url?: unknown } & Record<string, unknown> } | null
      // #2381: The media and avatar routes write this refusal for the photo editor.
      if (response.status === 503 && value?.code === 'IMAGE_UPLOAD_UNAVAILABLE' && typeof value.error === 'string') {
        throw Object.assign(new Said(value.error), responseDetails, { code: value.code })
      }
      const message = value?.message ?? value?.error
      if (typeof message === 'string' && message.trim()) { failure.message = message; failure.worded = true }
      // An HTTPError names the field in its data; a JSON response names it beside its error.
      const field = value?.data?.field ?? value?.field
      if (typeof field === 'string' && field) failure.field = field
      // A refund the owner must approve first is refused with the screen that approves it.
      const approval = value?.data?.financial_approval_url
      if (typeof approval === 'string' && approval) failure.financial_approval_url = approval
      // A refusal a form can override names its code, and the details it is said with.
      if (value?.data && typeof value.data === 'object') failure.data = value.data
      if (typeof value?.data?.code === 'string') failure.code = value.data.code
      if (failure.code === 'APP_UPDATE_REQUIRED') { updateRequired = true; for (const fn of versions) fn() }
    }
    throw failure
  }
  const events = response.headers.get('x-announced-events')
  if (events) announced.push(...events.split(','))
  if (response.status === 204) return null
  const text = await response.text().catch((cause: unknown) => {
    if (signal?.aborted) throw cause
    throw Object.assign(new Error(`The body of HTTP ${response.status} could not be read`, { cause }), responseDetails)
  })
  return isJson ? JSON.parse(text) as unknown : text
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal, priority?: 'low') =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal, priority)
