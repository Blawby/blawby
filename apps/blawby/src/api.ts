import { apiPath } from '@blawby/dashboard/host'
import { apiBaseUrl, requestInit } from './auth'

/** The events this device's writes announced, until the platform takes them as read (`changed`). */
export const announced: string[] = []

/** A request to Blawby's API with this device's session (`requestInit`); a refusal throws with the server's message, its status and the body key it names as `field`. */
export async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal): Promise<unknown> {
  const init = await requestInit()
  const response = await fetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, body, credentials: init.credentials,
    headers: { accept: 'application/json', ...init.headers, ...(json && { 'content-type': 'application/json' }) },
  })
  const isJson = response.headers.get('content-type')?.includes('application/json')
  if (!response.ok) {
    const failure: Error & { statusCode: number; requestId: string | null; field?: string; financial_approval_url?: string; code?: string; data?: Record<string, unknown> } = Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { statusCode: response.status, requestId: response.headers.get('x-request-id') })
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
    }
    throw failure
  }
  const events = response.headers.get('x-announced-events')
  if (events) announced.push(...events.split(','))
  if (response.status === 204) return null
  return isJson ? await response.json() as unknown : await response.text()
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal) =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal)
