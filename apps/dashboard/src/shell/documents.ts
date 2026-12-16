import type { DashboardHost } from '../host'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'

interface Held { value?: unknown; at: number }
interface Reading { promise: Promise<unknown>; invalidate(): void; observed?: boolean; replacement?: Reading }
const changes = new Set<(scope: DocumentChange) => void>()
export function changeDocuments(scope: DocumentChange) { for (const listener of changes) listener(scope) }
export function subscribeChanges(listener: (scope: DocumentChange) => void) { changes.add(listener); return () => { changes.delete(listener) } }

const discarded = Symbol()

/** Retain read-ahead documents and coalesce concurrent reads of the same document. */
export function createDocuments(request: () => DashboardHost['request']) {
  const held = new Map<string, Held>()
  const reading = new Map<string, Reading>()
  const generations = new Map<string, number>()
  const listeners = new Set<{ id: symbol; path: string; refresh(): void }>()
  let opening: { path: string; generation: number; take(): Promise<unknown> } | undefined
  const prepared = (entry: Held | undefined, fresh: number) => entry?.value !== undefined && Date.now() - entry.at < fresh

  function generation(path: string) {
    if (!generations.has(path)) generations.set(path, 0)
    return generations.get(path)!
  }

  function read(path: string, signal?: AbortSignal): Reading {
    const current = !signal && reading.get(path)
    if (current) return current
    const before = generation(path)
    let invalidate!: () => void
    const invalidated = new Promise(resolve => { invalidate = () => resolve(discarded) })
    const response = request()(path, undefined, undefined, signal)
    const pending = Promise.race([response, invalidated]).then(value => {
      return generation(path) === before ? value : discarded
    }, (cause: unknown) => {
      if (generation(path) !== before && !signal?.aborted) return discarded
      throw cause
    }).finally(() => { if (reading.get(path)?.promise === pending) reading.delete(path) })
    const flight = { promise: pending, invalidate }
    if (!signal) reading.set(path, flight)
    return flight
  }

  async function currentRead(path: string, signal?: AbortSignal, pending?: Reading): Promise<unknown> {
    if (!pending && !signal && opening?.path === path && opening.generation === generation(path)) {
      const prepared = opening
      opening = undefined
      return prepared.take()
    }
    pending ??= read(path, signal)
    pending.observed = true
    const value = await pending.promise
    if (value !== discarded) return value
    return currentRead(path, signal, pending.replacement ?? read(path, signal))
  }

  return {
    finishNavigation(path?: string) {
      if (opening?.path !== path) opening = undefined
    },
    open(path?: string, fresh = 0) {
      if (path && opening?.path === path && opening.generation === generation(path)) return
      opening = undefined
      if (!path || prepared(held.get(path), fresh)) return
      const before = generation(path)
      const result = currentRead(path).then(value => ({ value }), error => ({ error }))
      opening = { path, generation: before, async take() {
        const outcome = await result
        if ('error' in outcome) throw outcome.error
        return outcome.value
      } }
    },
    invalidate(scope: DocumentChange) {
      for (const [path, before] of generations) {
        if (!affectedDocument(scope, path)) continue
        generations.set(path, before + 1)
        held.delete(path)
        const outdated = reading.get(path)
        reading.delete(path)
        // An open pane can take the fresh read at once, even if the old request is still waiting.
        if (outdated?.observed) outdated.replacement = read(path)
        outdated?.invalidate()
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
      if (opening?.path === path && opening.generation === generation(path)) return currentRead(path)
      const entry = held.get(path)
      const pending = reading.get(path)
      return pending ? currentRead(path, undefined, pending) : prepared(entry, fresh) ? Promise.resolve(entry?.value) : undefined
    },
    prefetch(path: string, fresh: number): Promise<unknown> {
      const entry = held.get(path)
      if (prepared(entry, fresh)) return Promise.resolve(entry?.value)
      const before = generation(path)
      return read(path).promise.then(value => {
        if (value === discarded || generation(path) !== before) return undefined
        held.set(path, { value, at: Date.now() })
        return value
      }, () => {
        if (held.get(path) === entry) held.delete(path)
        return undefined
      })
    },
  }
}
