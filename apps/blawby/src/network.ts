export const networkFetch: typeof fetch = (input, init) => fetch(input, init).catch((cause: unknown) => {
  if (init?.signal?.aborted) throw cause
  throw Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true })
})
