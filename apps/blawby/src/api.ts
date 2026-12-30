import { useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { apiPath, isUnreachable, networkFetch } from '@blawby/dashboard/host'
import { apiBaseUrl, requestInit } from './auth'

/** Why the page's reads were cancelled: nobody is left to answer them, so they are not failures to report. */
class EndedRead extends Error {}

// The page's reads, cancelled together, responses still streaming included, when the browser discards the page or the reader ends its session.
let pageReads = Platform.OS === 'web' && typeof window !== 'undefined' ? new AbortController() : undefined
if (pageReads) {
  window.addEventListener('pagehide', (event) => {
    // A page entering the back-forward cache can resume its reads when restored.
    if (!event.persisted) pageReads?.abort(new EndedRead('The page was discarded'))
  })
}

export function isDepartedPageRead(cause: unknown): boolean {
  return cause instanceof EndedRead
}

/**
 * Ends the session the reader chose to leave (`end`: sign out, delete the account, sign in again). The page's reads end first, so none still in
 * flight or begun while it ends is answered 401; the browser then loads its next page, and a session that failed to end keeps reading. An app's
 * screens close with the session they read for (app/_layout.tsx).
 */
export async function endSession(end: () => Promise<void>): Promise<void> {
  if (!pageReads) return end()
  pageReads.abort(new EndedRead('The session ended'))
  try { await end() } catch (error) {
    pageReads = new AbortController()
    throw error
  }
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

// The server stopped supporting this version of the app: every request is refused until it is updated.
let updateRequired = false
const versions = new Set<() => void>()
export const useUpdateRequired = () => useSyncExternalStore(fn => { versions.add(fn); return () => { versions.delete(fn) } }, () => updateRequired)

/** A request to Blawby's API with this device's session (`requestInit`); a refusal throws with the server's message, its status and the body key it names as `field`. */
export async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low'): Promise<unknown> {
  if (method === 'GET') {
    const pageSignal = pageReads?.signal
    const readSignal = pageSignal && signal ? AbortSignal.any([signal, pageSignal]) : pageSignal ?? signal
    return answer(path, method, body, json, readSignal, priority)
  }
  writing++
  try { return await answer(path, method, body, json, signal) } finally { answered() }
}

async function answer(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low'): Promise<unknown> {
  const init = await requestInit()
  const response = await networkFetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials, ...(priority && { priority }),
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  }).catch((cause: unknown) => {
    if (signal && !isUnreachable(cause) && isDepartedPageRead(signal.reason)) throw signal.reason
    throw cause
  })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  const responseDetails = {
    statusCode: response.status, requestId: response.headers.get('x-request-id'), requestPath: path.split('?')[0], worded: false, writeResponse: method !== 'GET',
  }
  if (!response.ok) {
    const failure: Error & typeof responseDetails & { field?: string; financial_approval_url?: string; code?: string; data?: Record<string, unknown> } = Object.assign(new Error(`No refusal sentence in HTTP ${response.status}`), responseDetails)
    if (isJson) {
      const value = await response.json().catch((cause: unknown) => { throw Object.assign(failure, { cause }) }) as { message?: unknown; error?: unknown; field?: unknown; data?: { code?: unknown; field?: unknown; financial_approval_url?: unknown } & Record<string, unknown> } | null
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
    if (signal?.aborted) throw isDepartedPageRead(signal.reason) ? signal.reason : cause
    throw Object.assign(new Error(`The body of HTTP ${response.status} could not be read`, { cause }), responseDetails)
  })
  return isJson ? JSON.parse(text) as unknown : text
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal, priority?: 'low') =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal, priority)
