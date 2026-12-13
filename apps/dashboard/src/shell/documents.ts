import type { DashboardHost } from '../host'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'

interface Held { value?: unknown; at: number }
const changes = new Set<(scope: DocumentChange) => void>()
export function changeDocuments(scope: DocumentChange) { for (const listener of changes) listener(scope) }
export function subscribeChanges(listener: (scope: DocumentChange) => void) { changes.add(listener); return () => { changes.delete(listener) } }

const discarded = Symbol()

/** Retain read-ahead documents and coalesce concurrent reads of the same document. */
export function createDocuments(request: () => DashboardHost['request']) {
  const held = new Map<string, Held>()
  const reading = new Map<string, Promise<unknown>>()
  const generations = new Map<string, number>()
  const listeners = new Set<{ id: symbol; path: string; refresh(): void }>()
  const prepared = (entry: Held | undefined, fresh: number) => entry?.value !== undefined && Date.now() - entry.at < fresh

  function generation(path: string) {
    if (!generations.has(path)) generations.set(path, 0)
    return generations.get(path)!
  }

  function read(path: string, signal?: AbortSignal): Promise<unknown> {
    const current = !signal && reading.get(path)
    if (current) return current
    const before = generation(path)
    const pending = request()(path, undefined, undefined, signal).then(value => {
      return generation(path) === before ? value : discarded
    }, (cause: unknown) => {
      if (generation(path) !== before && !signal?.aborted) return discarded
      throw cause
    }).finally(() => { if (reading.get(path) === pending) reading.delete(path) })
    if (!signal) reading.set(path, pending)
    return pending
  }

  async function currentRead(path: string, signal?: AbortSignal, pending = read(path, signal)): Promise<unknown> {
    const value = await pending
    if (value !== discarded) return value
    return currentRead(path, signal)
  }

  return {
    invalidate(scope: DocumentChange) {
      for (const [path, before] of generations) {
        if (!affectedDocument(scope, path)) continue
        generations.set(path, before + 1)
        held.delete(path)
        reading.delete(path)
      }
    },
    refresh(scope: DocumentChange) {
      for (const listener of listeners) {
        if (listener.id !== scope.writer && affectedDocument(scope, listener.path)) listener.refresh()
      }
    },
    subscribe(id: symbol, path: string, refresh: () => void) {
      const subscription = { id, path, refresh }
      listeners.add(subscription)
      return () => { listeners.delete(subscription) }
    },
    generation,
    read: currentRead,
    held: (path: string) => held.get(path)?.value,
    arriving(path: string, fresh: number): Promise<unknown> | undefined {
      const entry = held.get(path)
      const pending = reading.get(path)
      return pending ? currentRead(path, undefined, pending) : prepared(entry, fresh) ? Promise.resolve(entry?.value) : undefined
    },
    prefetch(path: string, fresh: number): Promise<unknown> {
      const entry = held.get(path)
      if (prepared(entry, fresh)) return Promise.resolve(entry?.value)
      const before = generation(path)
      return read(path).then(value => {
        if (value === discarded || generation(path) !== before) return undefined
        held.set(path, { value, at: Date.now() })
        return value
      }, () => undefined)
    },
  }
}
