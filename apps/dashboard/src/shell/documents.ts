import { createContext } from 'react'
import type { DashboardHost } from '../host'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'
import { resolveDashboardLevels, type DashboardLevel } from '../../../../shared/dashboard-route'
import { responseStatus } from '../../../../shared/error-telemetry'

interface Held { value: unknown; opened: number; presented: boolean; read: number }
interface Reading { navigation: number; promise: Promise<unknown>; controller: AbortController; discard(): void; waiting: number }
const changes = new Set<(scope: DocumentChange) => void>()
export function changeDocuments(scope: DocumentChange) { for (const listener of changes) listener(scope) }
export function subscribeChanges(listener: (scope: DocumentChange) => void) { changes.add(listener); return () => { changes.delete(listener) } }

const lists = new Map<string, string>()
const conversationLists = new Set(['organization-messages', 'messages-past'])
/** The panes of an address. The list a conversation or a panel was opened from stays beside it, and beside what it opens, until the reader leaves for another screen. */
export function shownDashboardLevels(url: string): DashboardLevel[] {
  const levels = resolveDashboardLevels(url, lists)
  if (!levels.slice(0, -1).some(level => conversationLists.has(level.id))) lists.clear()
  return levels
}
/** A pane opens `to`: what a conversation list opens keeps that list. */
export function openingFrom(pane: DashboardLevel, to: string) {
  const under = pane.path + '/'
  if (conversationLists.has(pane.id) && to.startsWith(under)) lists.set(under + to.slice(under.length).split(/[/?]/)[0]!, pane.documentPath)
}

const documentLimit = 64
const discarded = Symbol()
const aborted = (signal?: AbortSignal) => signal?.reason ?? Object.assign(new Error('The read was aborted'), { name: 'AbortError' })
export const DashboardDocuments = createContext<ReturnType<typeof createDocuments> | undefined>(undefined)

/** Retain foreground and read-ahead documents for the lifetime of this workspace. */
export function createDocuments(request: () => DashboardHost['request'], report: () => DashboardHost['reportError']) {
  const held = new Map<string, Held>()
  const reading = new Map<string, Reading>()
  const generations = new Map<string, number>()
  const listeners = new Set<{ id: symbol; path: string; refresh(): void }>()
  const watchers = new Set<(path: string, value: unknown) => void>()
  let visit = 0
  let navigation = 0
  let changed = 0
  /** The reads a navigation started for the screens it opens, each taken by the first of those screens to read its document. */
  const openings = new Map<string, { controller: AbortController; outcome: Promise<{ value: unknown } | { error: unknown }>; failed?: unknown }>()
  const take = async (outcome: Promise<{ value: unknown } | { error: unknown }>) => {
    const answer = await outcome
    if ('error' in answer) throw answer.error
    return answer.value
  }
  const generation = (path: string) => generations.get(path) ?? 0
  function forget(path: string) {
    held.delete(path)
    trimGeneration(path)
  }
  function trimGeneration(path: string) {
    if (!held.has(path) && !reading.has(path) && ![...listeners].some(listener => listener.path === path)) generations.delete(path)
  }
  function remember(path: string, value: unknown, foreground = false, read = navigation) {
    const previous = held.get(path)
    const unchanged = previous && (previous.value === value || JSON.stringify(previous.value) === JSON.stringify(value))
    const document = unchanged ? previous.value : value
    const opened = foreground ? ++visit : previous?.opened ?? 0
    if (!previous && held.size >= documentLimit) {
      let oldest: [string, Held] | undefined
      for (const entry of held) if (!oldest || entry[1].opened < oldest[1].opened) oldest = entry
      if (!opened && oldest?.[1].opened) return document
      if (oldest) forget(oldest[0])
    }
    held.set(path, { value: document, opened, read, presented: Boolean(unchanged && previous.presented) })
    return document
  }

  function flightFor(path: string, low: boolean): Reading {
    const existing = reading.get(path)
    if (existing) return existing
    const controller = new AbortController()
    let discard!: () => void
    const discardedRead = new Promise<typeof discarded>(resolve => { discard = () => resolve(discarded) })
    const flight: Reading = {
      navigation, controller, waiting: 0, discard: () => { discard(); controller.abort() },
      promise: Promise.race([
        request()(path, undefined, undefined, controller.signal, low || held.has(path) ? 'low' : undefined),
        discardedRead,
      ]).then(value => {
        if (value === discarded || reading.get(path) !== flight) return discarded
        return remember(path, value, false, flight.navigation)
      }, cause => {
        if (reading.get(path) === flight && [401, 403, 404].includes(responseStatus(cause) ?? 0)) forget(path)
        if (flight.waiting) throw cause
        // Every screen that asked has left: nobody else hears this failure, so it is reported here and nothing is kept.
        if (reading.get(path) === flight) reading.delete(path)
        void report()(cause, 'Dashboard background refresh')
        return discarded
      }).finally(() => {
        if (reading.get(path) === flight) reading.delete(path)
        trimGeneration(path)
      }),
    }
    reading.set(path, flight)
    return flight
  }

  /** A request on the wire is finished when its callers leave: its answer is held as if they were still there, so a screen that closes or
   * re-subscribes does not cost the next reader a second request, and its failure is reported. Only an invalidation discards it, and each screen still waiting then asks again. */
  async function join(path: string, signal: AbortSignal | undefined, low: boolean, flight: Reading): Promise<unknown> {
    flight.waiting++
    let abort: (() => void) | undefined
    const waiting = signal ? new Promise<unknown>((resolve, reject) => {
      abort = () => reject(aborted(signal))
      signal.addEventListener('abort', abort, { once: true })
      flight.promise.then(resolve, reject)
    }) : flight.promise
    try {
      const value = await waiting
      if (value === discarded) {
        if (low) return undefined
        if (signal?.aborted) throw aborted(signal)
        // The change dropped what was held: an answer held now was read after it.
        const newer = held.get(path)
        return newer ? newer.value : join(path, signal, false, flightFor(path, false))
      }
      if (!low && !held.get(path)?.opened) remember(path, value, true, flight.navigation)
      return value
    } finally {
      flight.waiting--
      if (abort) signal?.removeEventListener('abort', abort)
    }
  }

  async function currentRead(path: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw aborted(signal)
    const prepared = signal ? undefined : openings.get(path)
    if (prepared) {
      openings.delete(path)
      return take(prepared.outcome)
    }
    return join(path, signal, false, flightFor(path, false))
  }
  function closeOpenings(keep: readonly string[] = []) {
    for (const [path, opening] of openings) {
      if (keep.includes(path)) continue
      openings.delete(path)
      // A read that failed before any screen took it is reported here; one still on the wire is cancelled, as nobody will draw it.
      if ('failed' in opening) void report()(opening.failed, 'Dashboard background refresh')
      else opening.controller.abort()
    }
  }

  let connections = 0
  let disconnect: (() => void) | undefined
  const store = {
    connect() {
      if (!connections++) disconnect = subscribeChanges(scope => { store.invalidate(scope); store.refresh(scope) })
      return () => { if (!--connections) { disconnect?.(); disconnect = undefined; closeOpenings() } }
    },
    /** The address now on screen reads `paths`: a read started for any other screen is no longer anyone's. */
    finishNavigation(paths: readonly string[]) {
      navigation++
      closeOpenings(paths)
    },
    /** Starts the read of a screen a navigation opens, unless its document is held, and returns how it ends; the screen that takes it shows a failure. Without `eager`, only a read already on the wire is taken. */
    open(path: string, eager = true): Promise<{ value: unknown } | { error: unknown }> | undefined {
      const started = openings.get(path)
      if (started) return started.outcome
      if (held.has(path) || (!eager && !reading.has(path))) return undefined
      const controller = new AbortController()
      const opening: { controller: AbortController; outcome: Promise<{ value: unknown } | { error: unknown }>; failed?: unknown } = {
        controller,
        outcome: currentRead(path, controller.signal).then(value => ({ value }), (error: unknown) => {
          if (!controller.signal.aborted) opening.failed = error
          return { error }
        }),
      }
      openings.set(path, opening)
      return opening.outcome
    },
    invalidate(scope: DocumentChange) {
      for (const path of new Set([...held.keys(), ...reading.keys(), ...[...listeners].map(item => item.path)])) {
        if (!affectedDocument(scope, path)) continue
        generations.set(path, ++changed)
        openings.get(path)?.controller.abort()
        openings.delete(path)
        const outdated = reading.get(path)
        reading.delete(path)
        held.delete(path)
        trimGeneration(path)
        outdated?.discard()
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
      return () => { listeners.delete(subscription); trimGeneration(path) }
    },
    watch(listener: (path: string, value: unknown) => void) {
      watchers.add(listener)
      return () => { watchers.delete(listener) }
    },
    presented(path: string, initial?: unknown) {
      if (initial !== undefined && !generation(path) && !held.has(path)) remember(path, initial, true)
      const entry = held.get(path)
      if (!entry) return
      if (!entry.opened) entry.opened = ++visit
      entry.presented = true
      for (const watch of watchers) watch(path, entry.value)
    },
    visit(path: string) {
      const entry = held.get(path)
      if (entry) entry.opened = ++visit
    },
    drawn(path: string) { const entry = held.get(path); return entry?.presented ? entry.value : undefined },
    seed(documents: Readonly<Record<string, unknown>>) {
      for (const [path, value] of Object.entries(documents)) {
        if (!generation(path) && !held.has(path)) remember(path, value)
      }
    },
    generation,
    read: currentRead,
    held: (path: string) => held.get(path)?.value,
    arriving(path: string): Promise<unknown> | undefined {
      if (openings.has(path) || reading.has(path)) return currentRead(path)
    },
    prefetch(path: string, signal?: AbortSignal): Promise<unknown> {
      if (signal?.aborted) throw aborted(signal)
      const entry = held.get(path)
      if (entry) return Promise.resolve(entry.value)
      if (held.size >= documentLimit && [...held.values()].every(entry => entry.opened)) return Promise.resolve(undefined)
      return join(path, signal, true, flightFor(path, true))
    },
  }
  return store
}
