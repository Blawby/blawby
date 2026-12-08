import { apiPath } from '@blawby/dashboard/host'
import { apiBaseUrl, requestInit } from './auth'

/** A request to Blawby's API with this device's session (`requestInit`); a refusal throws with the server's message and status. */
export async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal): Promise<unknown> {
  const init = await requestInit()
  const response = await fetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials,
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  if (!response.ok) {
    const failure = Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { statusCode: response.status, requestId: response.headers.get('x-request-id') })
    if (isJson) {
      const value = await response.json() as { message?: unknown; error?: unknown } | null
      const message = value?.message ?? value?.error
      if (typeof message === 'string' && message) failure.message = message
    }
    throw failure
  }
  if (response.status === 204) return null
  return isJson ? await response.json() as unknown : await response.text()
}

/** Reads started before anything asked for them, by path: the first GET of the path takes the one under way. */
const started = new Map<string, Promise<unknown>>()

export function api(path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const early = method === 'GET' && !body ? started.get(path) : undefined
  if (!early) return send(path, method, body && JSON.stringify(body), Boolean(body), signal)
  started.delete(path)
  return early
}

/**
 * Starts reading `path` now. If it answers before anything asks for it, `landed` has the document; if it fails first, the next read of the path
 * is a new request that reports its own outcome. A read that asks while it is under way takes this one, its answer or its failure.
 */
export function startRead(path: string, landed: (value: unknown) => void) {
  const reading = send(path, 'GET', undefined, false)
  started.set(path, reading)
  const settle = () => {
    const unclaimed = started.get(path) === reading
    if (unclaimed) started.delete(path)
    return unclaimed
  }
  reading.then(value => { if (settle()) landed(value) }, settle)
}

/** Reads started for documents that are no longer current (a navigation away, a saved change): the next read of each path is a new request. */
export function dropStartedReads() {
  started.clear()
}
