import { apiPath } from '@blawby/dashboard/host'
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

/** A request to Blawby's API with this device's session (`requestInit`); a refusal throws with the server's message, its status and the body key it names as `field`. */
export async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal): Promise<unknown> {
  if (method === 'GET') return answer(path, method, body, json, signal)
  writing++
  try { return await answer(path, method, body, json, signal) } finally { answered() }
}

async function answer(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal): Promise<unknown> {
  const init = await requestInit()
  // A request that never reached the server is marked so, in this one place: the dashboard says it in the document's own words.
  const response = await fetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials,
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  }).catch((cause: unknown) => { throw signal?.aborted ? cause : Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true }) })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  if (!response.ok) {
    const failure: Error & { statusCode: number; requestId: string | null; field?: string; financial_approval_url?: string; code?: string; data?: Record<string, unknown> } = Object.assign(new Error(`No refusal sentence in HTTP ${response.status}`), { statusCode: response.status, requestId: response.headers.get('x-request-id') })
    if (isJson) {
      const value = await response.json() as { message?: unknown; error?: unknown; field?: unknown; data?: { code?: unknown; field?: unknown; financial_approval_url?: unknown } & Record<string, unknown> } | null
      const message = value?.message ?? value?.error
      if (typeof message === 'string' && message) failure.message = message
      // An HTTPError names the field in its data; a JSON response names it beside its error.
      const field = value?.data?.field ?? value?.field
      if (typeof field === 'string' && field) failure.field = field
      // A refund the owner must approve first is refused with the screen that approves it.
      const approval = value?.data?.financial_approval_url
      if (typeof approval === 'string' && approval) failure.financial_approval_url = approval
      // A refusal a form can override names its code, and the details it is said with.
      if (typeof value?.data?.code === 'string') Object.assign(failure, { code: value.data.code, data: value.data })
      if (typeof message === 'string' && message) throw failure
    }
    throw new Error(failure.message, { cause: failure })
  }
  const events = response.headers.get('x-announced-events')
  if (events) announced.push(...events.split(','))
  if (response.status === 204) return null
  return isJson ? await response.json() as unknown : await response.text()
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal) =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal)
