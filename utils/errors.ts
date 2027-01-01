/** What the server said of a refused request, in the sentence it wrote for the reader; null when it wrote none. */
export function serverErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const { error, message, statusMessage } = data as Record<string, unknown>
  const nested = error && typeof error === 'object' ? (error as Record<string, unknown>).message : null
  return [nested, error, message, statusMessage].find((text): text is string => typeof text === 'string' && text !== '') ?? null
}

/** A failed request's own text names its method, address and status: for a log, never for the reader. */
export const isRequestError = (error: unknown): boolean => error instanceof Error && (error.name === 'FetchError' || error.name === 'ApiClientError')

export function getErrorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback
  const said = serverErrorMessage((error as Record<string, unknown>).data)
  if (said !== null) return said
  const message = (error as Record<string, unknown>).message
  return !isRequestError(error) && typeof message === 'string' && message ? message : fallback
}

/**
 * Whether the thing being edited is absent, as opposed to a request that
 * failed.
 *
 * The two need different answers. A record that is not there is not a page, and
 * `DESIGN.md` says an unsupported route 404s rather than rendering something in
 * its place. A request that failed is a state the surface shows, because the
 * record may well still exist. Rendering "not found" inside the pane for both
 * made a deleted record look like a broken editor.
 */
export function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { statusCode?: unknown, status?: unknown }
  return candidate.statusCode === 404 || candidate.status === 404
}

export function getErrorIllustration(error: unknown): string {
  if (error && typeof error === 'object') {
    const { statusCode, status } = error as { statusCode?: unknown, status?: unknown }
    if (statusCode === 403 || status === 403) return '/images/empty-states/locked.webp'
    if (isNotFoundError(error) || statusCode === 410 || status === 410) return '/images/empty-states/not-found.webp'
  }
  return '/images/empty-states/error.webp'
}

/**
 * Answers the canonical not-found for a record that is absent.
 *
 * Every level of an editor chain decides whether its record exists by looking
 * into the loaded page, so the answer arrives in a watcher rather than in
 * setup. A `throw` there only reaches Nuxt during the server render: on a
 * client navigation Vue reports it and keeps rendering whatever was underneath,
 * which is how a missing section came to paint itself as a divider. `showError`
 * is what reaches the error page on the client, and on the server it only
 * reaches the payload — answering HTTP 200 with the error page drawn after
 * hydration. Each environment is given the one that answers.
 *
 * It returns the error it raised, so page setup — where nothing after a 404
 * should run — can `throw showNotFound()`: the error page is already up by then.
 */
export function showNotFound(statusMessage = 'Page not found'): ReturnType<typeof showError> {
  const error = createError({ statusCode: 404, statusMessage })
  if (import.meta.server) throw error
  return showError(error)
}
