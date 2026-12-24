/**
 * Every read and write the dashboard awaits. One that never reached the server is marked `unreachable`, in this one place: the dashboard says it
 * in the document's own words. `requestPath` names it in the failure's report.
 */
export const networkFetch: typeof fetch = (input, init) => fetch(input, init).catch((cause: unknown) => {
  if (init?.signal?.aborted) throw cause
  const requestPath = String(input instanceof Request ? input.url : input).replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0]
  throw Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true, requestPath })
})
