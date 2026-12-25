/** Leaving a page cancels what it has not finished reading, an answer's body included, and a page that is gone runs no further task: a failure told one
 * task later is only heard by a page still open, so a cancelled read is never taken for a failed one. */
const stillOpen = () => new Promise(resolve => setTimeout(resolve, 0))

/**
 * Every read and write the dashboard awaits. One with no answer at all is marked `unreachable`, in this one place: the dashboard says it in the
 * document's own words. An answer whose headers arrived is an answer: it keeps its status and headers, and reading a body that was cut short fails.
 */
export const networkFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init).catch(async (cause: unknown) => {
    await stillOpen()
    if (init?.signal?.aborted) throw cause
    throw Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true })
  })
  // Chrome gives an answer without content (204) an empty stream all the same, and a Response of such a status takes no body.
  if (process.env.EXPO_OS !== 'web' || !response.body || [204, 205, 304].includes(response.status)) return response
  const body = await response.arrayBuffer().catch(async (cause: unknown) => {
    await stillOpen()
    return new ReadableStream({ start: controller => controller.error(cause) })
  })
  // An answer read to its end with nothing in it has no body, as a 204 or 304 must not.
  return new Response(body instanceof ArrayBuffer && !body.byteLength ? null : body, response)
}
