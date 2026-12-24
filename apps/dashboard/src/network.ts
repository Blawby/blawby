/**
 * Every read and write the dashboard awaits. A request that never got its whole answer is marked `unreachable`, in this one place: the dashboard says
 * it in the document's own words. Leaving a page cancels what it has not finished reading, an answer's body included, and a page that is gone runs no
 * further task: a failure told one task later is only heard by a page still open, so a cancelled read is never taken for a failed one.
 */
export const networkFetch: typeof fetch = async (input, init) => {
  try {
    const response = await fetch(input, init)
    return process.env.EXPO_OS === 'web' && response.body ? new Response(await response.arrayBuffer(), response) : response
  } catch (cause) {
    await new Promise(resolve => setTimeout(resolve, 0))
    if (init?.signal?.aborted) throw cause
    throw Object.assign(new Error('The request did not reach the server', { cause }), { unreachable: true })
  }
}
