import type { DashboardHost } from '../host'

/** `failure` is why the last read ahead failed: the screen that opens reads again and reports its own. */
interface Held { value?: unknown; at: number; reading?: Promise<unknown>; failure?: unknown }

/**
 * The documents the shell has read, by path: each tab's document read before the reader opens it, and the last read of every screen. A screen opened
 * again draws what is held at once and reads again behind it; two reads of one path at once are one request.
 */
export function createDocuments(request: () => DashboardHost['request']) {
  const held = new Map<string, Held>()
  function read(path: string) {
    const entry = held.get(path)
    if (entry?.reading) return entry.reading
    const reading = request()(path).then((value) => {
      held.set(path, { value, at: Date.now() })
      return value
    }, (cause: unknown) => {
      // What was held stays held; the screen that asked shows the failure.
      held.set(path, { ...entry, at: entry?.at ?? 0, reading: undefined })
      throw cause
    })
    held.set(path, { ...entry, at: entry?.at ?? 0, reading })
    return reading
  }
  const transport: DashboardHost['request'] = (path, method = 'GET', body, signal) => {
    if (method !== 'GET' || body) return request()(path, method, body, signal)
    if (!signal) return read(path)
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      read(path).then(resolve, reject)
    })
  }
  return {
    request: transport,
    /** What is held for `path`, if anything: a document to draw while it is read again. */
    held: (path: string) => held.get(path)?.value,
    hold(path: string, value: unknown) { if (!held.has(path)) held.set(path, { value, at: Date.now() }) },
    /**
     * Reads `path` ahead unless it is being read or was read within `fresh` ms, and gives the document. A failure is the opening screen's to report, so
     * it is read again then; the read ahead gives nothing.
     */
    prefetch(path: string, fresh: number): Promise<unknown> {
      const entry = held.get(path)
      if (entry?.value !== undefined && !entry.reading && Date.now() - entry.at < fresh) return Promise.resolve(entry.value)
      return read(path).then(undefined, (failure: unknown) => {
        held.set(path, { ...held.get(path), at: held.get(path)?.at ?? 0, failure })
        return undefined
      })
    },
  }
}
