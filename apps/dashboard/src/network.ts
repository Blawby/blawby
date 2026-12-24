/** Every read and write the dashboard awaits. One that never reached the server is marked `unreachable`, in this one place: the dashboard says it in the document's own words. */
export const networkFetch: typeof fetch = (input, init) => fetch(input, init).catch((cause: unknown) => {
  if (init?.signal?.aborted) throw cause
  throw Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true })
})
