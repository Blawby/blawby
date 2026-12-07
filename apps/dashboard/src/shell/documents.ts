import type { DashboardHost } from '../host'

interface Held { value?: unknown; at: number; reading?: Promise<unknown> }

/**
 * The documents the shell reads ahead of a click: each tab's, and the row a tab opens beside it. A pane that opens on one draws it and reads it again
 * itself; nothing a screen reads is held here, so a form never opens on a copy of its own earlier state.
 */
export function createDocuments(request: () => DashboardHost['request']) {
  const held = new Map<string, Held>()
  return {
    held: (path: string) => held.get(path)?.value,
    /**
     * Reads `path` ahead unless it is being read or was read within `fresh` ms, and gives the document. A read ahead that fails holds nothing new and
     * gives nothing: the pane that opens reads the document itself and reports its own failure.
     */
    prefetch(path: string, fresh: number): Promise<unknown> {
      const entry = held.get(path)
      if (entry?.reading) return entry.reading
      if (entry?.value !== undefined && Date.now() - entry.at < fresh) return Promise.resolve(entry.value)
      const reading = request()(path).then((value) => {
        held.set(path, { value, at: Date.now() })
        return value
      }, () => {
        held.set(path, { value: entry?.value, at: entry?.at ?? 0 })
        return undefined
      })
      held.set(path, { value: entry?.value, at: entry?.at ?? 0, reading })
      return reading
    },
  }
}
