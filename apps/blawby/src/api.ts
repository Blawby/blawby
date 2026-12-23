import { useSyncExternalStore } from 'react'
import { apiPath } from '@blawby/dashboard/host'
import { networkFetch } from './network'
import { apiBaseUrl, requestInit } from './auth'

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
  if (method === 'GET') return heard(answer(path, method, body, json, signal, priority))
  writing++
  try { return await heard(answer(path, method, body, json, signal)) } finally { answered() }
}

/** Leaving a page cancels its unanswered requests, and a page that is gone runs no further task: a failure told one task later is only heard by a
 * page still open, so a cancelled read is never taken for a server that could not be reached. */
async function heard<T>(request: Promise<T>): Promise<T> {
  try { return await request } catch (cause) {
    await new Promise(resolve => setTimeout(resolve, 0))
    throw cause
  }
}

async function answer(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal, priority?: 'low'): Promise<unknown> {
  const init = await requestInit()
  // A request that never reached the server is marked so, in this one place: the dashboard says it in the document's own words.
  const response = await networkFetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials, ...(priority && { priority }),
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  if (!response.ok) {
    const failure: Error & { statusCode: number; requestId: string | null; worded: boolean; writeResponse: boolean; field?: string; financial_approval_url?: string; code?: string; data?: Record<string, unknown> } = Object.assign(new Error(`No refusal sentence in HTTP ${response.status}`), {
      statusCode: response.status, requestId: response.headers.get('x-request-id'), worded: false, writeResponse: method !== 'GET',
    })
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
  return isJson ? await response.json() as unknown : await response.text()
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal, priority?: 'low') =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal, priority)
