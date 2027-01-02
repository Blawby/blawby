import type { FetchOptions } from 'ofetch'
import { $fetch } from 'ofetch'

type ApplicationFetchOptions<T> = Omit<FetchOptions<'json'>, 'method'> & {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  validate: Validator<T>
  coalesceKey?: string
}

type ApplicationRequestOptions = Omit<FetchOptions<'json'>, 'method'> & {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
}

const inFlightReads = new Map<string, Promise<unknown>>()

const stableValue = (value: unknown): string => {
  if (value === undefined) return ''
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`)
    .join(',')}}`
}

async function executeApiFetch<T>(
  request: string,
  options: ApplicationFetchOptions<T>,
  headers: Headers,
): Promise<T> {
  const method = options.method ?? 'GET'
  const { validate, coalesceKey, method: _method, ...fetchOptions } = options
  const run = async () => {
    let requestId: string | null = null
    try {
      const requestOptions: ApplicationRequestOptions = {
        ...fetchOptions,
        method,
        headers,
        retry: 0,
      }
      const response = await $fetch.raw<unknown>(request, requestOptions)
      requestId = response.headers.get('x-request-id')
      const value = response._data
      if (!validate(value)) {
        throw new ApiClientError(API_FAILURE, 502, 'INVALID_API_RESPONSE', requestId, {}, new Error(`Invalid response from ${request}: API response did not match its contract`))
      }
      return value as T
    } catch (error) {
      fetchOptions.signal?.throwIfAborted()
      const failure = normalizeApiError(error)
      const reason = failure.cause instanceof Error ? failure.cause.message : failure.message
      // One line of text: a browser log that prints an object as [object Object] hides which call failed and why.
      console.error(`[API] ${method} ${request} → ${failure.statusCode} ${failure.code ?? 'ERROR'}: ${reason} (request ${failure.requestId ?? requestId})`)
      throw failure
    }
  }

  if (method !== 'GET' || fetchOptions.signal) return await run()
  // Coalescing is browser-only to prevent SSR cross-request data leakage.
  // In server context, every request must stand alone without shared state.
  if (import.meta.server) return await run()
  const key = coalesceKey ?? `${request}:${stableValue(fetchOptions.query)}:${stableValue([...headers])}`
  const existing = inFlightReads.get(key) as Promise<T> | undefined
  if (existing) return await existing
  const pending = run().finally(() => {
    if (inFlightReads.get(key) === pending) inFlightReads.delete(key)
  })
  inFlightReads.set(key, pending)
  return await pending
}

/** The browser's and the server render's request to Blawby's own API, validated against its contract; a signed-in render forwards the cookie. */
export async function applicationFetch<T>(
  request: string,
  options: ApplicationFetchOptions<T>,
): Promise<T> {
  // `ofetch` is imported directly (not Nuxt's `$fetch`), so it has no notion of the current origin: a bare path is resolvable during SSR on
  // Workers only with an explicit baseURL, read synchronously before any `await` while the request context is still current.
  const baseURL = useRequestURL().origin
  const headers = new Headers(options.headers as HeadersInit)
  if (import.meta.server) {
    for (const [key, value] of Object.entries(useRequestHeaders(['cookie']))) {
      if (value) headers.set(key, value)
    }
  }
  return await executeApiFetch(request, { ...options, baseURL }, headers)
}
