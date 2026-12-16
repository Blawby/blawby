import type { DashboardHost } from '../host'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'
import { createContext } from 'react'

interface Held { value?: unknown; at: number; presented?: boolean; prefetched?: boolean }
interface Reading { promise: Promise<unknown>; invalidate(): void; observed?: boolean; replacement?: Reading; speculative?: AbortSignal }
const changes = new Set<(scope: DocumentChange) => void>()
export function changeDocuments(scope: DocumentChange) { for (const listener of changes) listener(scope) }
export function subscribeChanges(listener: (scope: DocumentChange) => void) { changes.add(listener); return () => { changes.delete(listener) } }

const discarded = Symbol()
export const DashboardDocuments = createContext<ReturnType<typeof createDocuments> | undefined>(undefined)

/** Retain foreground and read-ahead documents for the lifetime of this workspace. */
export function createDocuments(request: () => DashboardHost['request']) {
  const held = new Map<string, Held>()
  const reading = new Map<string, Reading>()
  const generations = new Map<string, number>()
  const listeners = new Set<{ id: symbol; path: string; refresh(): void }>()
  const watchers = new Set<(path: string, value: unknown) => void>()
  let opening: { path: string; generation: number; take(): Promise<unknown> } | undefined
  const prepared = (entry: Held | undefined, fresh: number) => entry?.value !== undefined && Date.now() - entry.at < fresh

  function generation(path: string) {
    if (!generations.has(path)) generations.set(path, 0)
    return generations.get(path)!
  }

  function remember(path: string, value: unknown, prefetched = false) {
    const previous = held.get(path)
    const old = previous?.value
    const unchanged = old === value || old !== undefined && JSON.stringify(old) === JSON.stringify(value)
    const document = unchanged ? old : value
    held.delete(path)
    held.set(path, { value: document, at: Date.now(), presented: unchanged && previous?.presented, prefetched: prefetched && !previous?.presented })
    if (held.size > 64) held.delete(held.keys().next().value!)
    return document
  }

  function read(path: string, signal?: AbortSignal, priority?: 'low'): Reading {
    const current = reading.get(path)
    if (current && !current.speculative?.aborted && (!signal || priority)) return current
    const before = generation(path)
    const controller = priority && signal ? new AbortController() : undefined
    const transport = controller?.signal ?? signal
    const cancel = () => { if (!flight.observed) controller?.abort(signal?.reason) }
    let invalidate!: () => void
    const invalidated = new Promise(resolve => { invalidate = () => resolve(discarded) })
    const response = request()(path, undefined, undefined, transport, priority ?? (held.has(path) ? 'low' : undefined))
    const pending: Promise<unknown> = Promise.race([response, invalidated]).then(value => {
      return value !== discarded && !transport?.aborted && generation(path) === before &&
        (!controller || reading.get(path)?.promise === pending) ? remember(path, value, Boolean(priority && !flight.observed)) : discarded
    }, (cause: unknown) => {
      if (generation(path) !== before && !transport?.aborted) return discarded
      throw cause
    }).finally(() => {
      signal?.removeEventListener('abort', cancel)
      if (reading.get(path)?.promise === pending) reading.delete(path)
    })
    const flight: Reading = { promise: pending, invalidate, speculative: controller?.signal }
    if (controller && signal) {
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once: true })
    }
    if (!signal || priority) reading.set(path, flight)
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
    signal?.throwIfAborted()
    return currentRead(path, signal, pending.replacement ?? read(path, signal))
  }

  let connections = 0
  let disconnect: (() => void) | undefined
  const store = {
    connect() {
      if (!connections++) disconnect = subscribeChanges(scope => { store.invalidate(scope); store.refresh(scope) })
      return () => { if (!--connections) { disconnect?.(); disconnect = undefined } }
    },
    finishNavigation(path?: string) {
      if (opening?.path !== path) opening = undefined
    },
    open(path?: string) {
      if (path && opening?.path === path && opening.generation === generation(path)) return
      opening = undefined
      if (!path || held.has(path)) return
      const before = generation(path)
      const result = currentRead(path).then(value => ({ value }), error => ({ error }))
      opening = { path, generation: before, async take() {
        const outcome = await result
        if ('error' in outcome) throw outcome.error
        return outcome.value
      } }
    },
    promote(path: string) {
      const pending = reading.get(path)
      if (pending && !pending.speculative?.aborted) pending.observed = true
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
    watch(listener: (path: string, value: unknown) => void) {
      watchers.add(listener)
      return () => { watchers.delete(listener) }
    },
    presented(path: string, initial?: unknown) {
      if (initial !== undefined && generation(path) === 0 && !held.has(path)) remember(path, initial)
      const entry = held.get(path)
      if (!entry) return
      entry.presented = true
      entry.prefetched = false
      for (const watch of watchers) watch(path, entry.value)
    },
    drawn(path: string) { const entry = held.get(path); return entry?.presented ? entry.value : undefined },
    seed(documents: Readonly<Record<string, unknown>>) {
      for (const [path, value] of Object.entries(documents)) {
        if (generation(path) === 0 && !held.has(path)) remember(path, value)
      }
    },
    generation,
    read: currentRead,
    held: (path: string) => held.get(path)?.value,
    freshPrefetch(path: string, fresh: number) {
      const entry = held.get(path)
      return Boolean(entry?.prefetched && prepared(entry, fresh))
    },
    arriving(path: string): Promise<unknown> | undefined {
      if (opening?.path === path && opening.generation === generation(path)) return currentRead(path)
      const pending = reading.get(path)
      return pending && !pending.speculative?.aborted ? currentRead(path, undefined, pending) : undefined
    },
    prefetch(path: string, fresh: number, signal?: AbortSignal): Promise<unknown> {
      const entry = held.get(path)
      if (prepared(entry, fresh)) return Promise.resolve(entry?.value)
      return read(path, signal, 'low').promise.then(value => value === discarded ? undefined : value)
    },
  }
  return store
}
