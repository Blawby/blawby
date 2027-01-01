import { createContext } from 'react'
import type { DashboardHost } from '../host'
import { refusal } from '../network'
import { affectedDocument, type DocumentChange } from '../../../../shared/dashboard-document-change'
import { resolveDashboardLevels, resolveDashboardRoute, type DashboardLevel } from '../../../../shared/dashboard-route'
import { responseStatus } from '../../../../shared/error-telemetry'

interface Held { value: unknown; opened: number; presented: boolean }
interface Reading { promise: Promise<unknown>; controller: AbortController; discard(): void; waiting: number; speculative: boolean }
interface SelectedNightsRefresh { summary: string; grid: string }
interface LocalChange { origin: symbol; returnTo?: string; paired?: SelectedNightsRefresh }
type ChangeListener = (scope: DocumentChange, local?: LocalChange) => void
const changes = new Set<ChangeListener>()
export function changeDocuments(scope: DocumentChange, local?: LocalChange) {
  for (const listener of changes) listener(scope, local)
}
export function subscribeChanges(listener: ChangeListener) { changes.add(listener); return () => { changes.delete(listener) } }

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
  const origin = Symbol()
  const held = new Map<string, Held>()
  const reading = new Map<string, Reading>()
  const generations = new Map<string, number>()
  const listeners = new Set<{ id: symbol; path: string; refresh(): void }>()
  const watchers = new Set<(path: string, value: unknown) => void>()
  let visit = 0
  let changed = 0
  // The documents one navigation read together. One that answered before its pane mounted waits for it in `ready`, so the pane sends no request of its own.
  let together: { paths: string[]; ready: Set<string> } | undefined
  let opening: { path: string; grid?: string; controller: AbortController; take(): Promise<unknown> } | undefined
  // Foreground flights can outlast their pane. Read-ahead waits for the requests to finish.
  let foreground = 0
  const quiet = new Set<() => void>()
  function finishForeground() {
    if (!--foreground) for (const listener of quiet) listener()
  }
  const generation = (path: string) => generations.get(path) ?? 0
  function forget(path: string) {
    held.delete(path)
    trimGeneration(path)
  }
  function trimGeneration(path: string) {
    if (!held.has(path) && !reading.has(path) && ![...listeners].some(listener => listener.path === path)) generations.delete(path)
  }
  function remember(path: string, value: unknown, foreground = false) {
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
    held.set(path, { value: document, opened, presented: Boolean(unchanged && previous.presented) })
    return document
  }

  function flightFor(path: string, low: boolean, read?: (signal: AbortSignal) => Promise<unknown>): Reading {
    const existing = reading.get(path)
    if (existing) return existing
    const controller = new AbortController()
    let discard!: () => void
    const discardedRead = new Promise<typeof discarded>(resolve => { discard = () => resolve(discarded) })
    const flight: Reading = {
      controller, waiting: 0, speculative: low, discard: () => { discard(); controller.abort() },
      promise: Promise.race([
        read ? read(controller.signal) : request()(path, undefined, undefined, controller.signal, low || held.has(path) ? 'low' : undefined),
        discardedRead,
      ]).then(value => {
        if (value === discarded || reading.get(path) !== flight) return discarded
        if (!flight.waiting && together?.paths.includes(path)) together.ready.add(path)
        return remember(path, value)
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
        if (!flight.speculative) finishForeground()
      }),
    }
    reading.set(path, flight)
    if (!low) foreground++
    return flight
  }

  /** One request answers several documents: each is a flight of its own, and the request ends once every flight has. */
  function flightsFrom(paths: string[], read: (signal: AbortSignal) => Promise<unknown>) {
    const controller = new AbortController()
    const response = read(controller.signal)
    let readers = paths.length
    return paths.map(path => flightFor(path, false, async signal => {
      signal.addEventListener('abort', () => { if (!--readers) controller.abort() }, { once: true })
      const value = await response as { documents: Record<string, unknown>; refusals?: Record<string, { status: number; message: string }> }
      const refused = value.refusals?.[path]
      if (refused) throw Object.assign(new Error(refused.message), { statusCode: refused.status })
      if (value.documents[path] === undefined) throw new Error('A combined read did not return one of its documents')
      return value.documents[path]
    }))
  }

  function selectedNightsRefresh(scope: DocumentChange, returnTo?: string): SelectedNightsRefresh | undefined {
    const source = scope.documents[0]
    if (scope.kind !== 'stay-nights' || !scope.writer || !source) return
    const summary = returnTo ? resolveDashboardRoute(returnTo) : undefined
    if (returnTo && summary?.id !== 'stay-nights') return
    const summaryPath = summary?.documentPath ?? source
    const url = new URL(summaryPath, 'https://dashboard.local')
    if (url.searchParams.has('concern')) return
    const calendar = url.searchParams.get('calendar')
    const grid = calendar && resolveDashboardRoute(calendar)
    if (!grid || !scope.documents.includes(grid.documentPath) || ![...listeners].some(listener => listener.path === grid.documentPath)) return
    return { summary: summaryPath, grid: grid.documentPath }
  }

  function refreshSelectedNights({ summary, grid }: SelectedNightsRefresh) {
    flightsFrom([summary, grid], signal => request()(summary + '&include_calendar=true', undefined, undefined, signal).catch((cause: unknown) => {
      const refused = refusal(cause)
      if (refused?.code !== 'SELECTED_NIGHTS_REFRESH_REFUSED') throw cause
      return refused.data
    }))
    // The mounted grid refreshes now. Use the ordinary opening read for the summary, even if it arrives before navigation.
    store.open(summary, true, grid)
  }

  /** A request a screen asked for is finished when its callers leave: its answer is held as if they were still there, so a screen that closes or
   * re-subscribes does not cost the next reader a second request, and its failure is reported. Only an invalidation discards it, and each screen still waiting then asks again.
   * A read ahead nobody waits for any more is cancelled. */
  async function join(path: string, signal: AbortSignal | undefined, low: boolean, flight: Reading): Promise<unknown> {
    flight.waiting++
    if (!low && flight.speculative) {
      foreground++
      flight.speculative = false
    }
    let abort: (() => void) | undefined
    let joined = true
    const leave = () => {
      if (!joined) return
      joined = false
      flight.waiting--
      if (abort) signal?.removeEventListener('abort', abort)
      if (flight.speculative && !flight.waiting && signal?.aborted && reading.get(path) === flight) {
        reading.delete(path)
        flight.discard()
        trimGeneration(path)
      }
    }
    const waiting = signal ? new Promise<unknown>((resolve, reject) => {
      abort = () => { reject(aborted(signal)); leave() }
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
      if (!low && !held.get(path)?.opened) remember(path, value, true)
      return value
    } finally {
      leave()
    }
  }

  async function currentRead(path: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw aborted(signal)
    if (!signal && opening?.path === path) {
      const prepared = opening
      opening = undefined
      return prepared.take()
    }
    const entry = together?.ready.delete(path) ? held.get(path) : undefined
    if (entry) return entry.value
    return join(path, signal, false, flightFor(path, false))
  }
  /** Drops what is held and on the wire for a document, which its next read then asks for anew. */
  function startOver(path: string) {
    const previous = reading.get(path)
    reading.delete(path)
    forget(path)
    previous?.discard()
  }
  function closeOpening() {
    opening?.controller.abort()
    opening = undefined
  }

  let connections = 0
  let disconnect: (() => void) | undefined
  const store = {
    refreshed(path: string) {
      // A newer live update to the grid also supersedes a summary waiting behind a save notice.
      if (opening?.grid === path) {
        const summary = opening.path
        closeOpening()
        const flight = reading.get(summary)
        reading.delete(summary)
        forget(summary)
        flight?.discard()
      }
    },
    /** A message changed the inbox and one of its conversations: a read of either that began before it may not have it, so whoever waits or opens one next gets a read that starts now. */
    messaged(inbox: string) {
      for (const path of new Set([...reading.keys(), ...together?.ready ?? []])) {
        if (path !== inbox && !/^\/api\/messages\/[^/]+\/screen\?/.test(path)) continue
        together?.ready.delete(path)
        startOver(path)
      }
    },
    changed(scope: DocumentChange, returnTo?: string) {
      const paired = selectedNightsRefresh(scope, returnTo)
      const change = paired && !scope.documents.includes(paired.summary) ? { ...scope, documents: [...scope.documents, paired.summary] } : scope
      changeDocuments(change, { origin, returnTo, paired })
      return change
    },
    connect() {
      if (!connections++) disconnect = subscribeChanges((scope, local) => {
        store.invalidate(scope)
        const own = local?.origin === origin ? local : undefined
        if (own?.paired) refreshSelectedNights(own.paired)
        // After deleting an article, the pane behind its settings is still mounted while the Blog opens.
        const returning = own?.returnTo ? new Set(resolveDashboardLevels(own.returnTo, lists).map(level => level.documentPath)) : undefined
        if (own?.paired) returning?.add(own.paired.grid)
        store.refresh(scope, returning)
      })
      return () => { if (!--connections) { disconnect?.(); disconnect = undefined; closeOpening() } }
    },
    finishNavigation(path?: string, foreground?: string) {
      if (together && !together.paths.includes(path ?? '')) together = undefined
      if (opening && opening.path !== path && opening.path !== foreground) closeOpening()
    },
    /** Reads the documents of the panes a navigation opens in one request, before the panes mount. A list that then opens its row in the address's place (`continued`) keeps the read that already asked for that row. A `fresh` document is read again even if a read of it is on the wire. */
    openTogether(org: string, paths: string[], continued = false, fresh?: string) {
      closeOpening()
      if (continued && paths.every(path => together?.ready.has(path) || reading.has(path))) {
        together = { paths: [...together?.paths ?? [], ...paths], ready: together?.ready ?? new Set() }
        return
      }
      if (fresh) startOver(fresh)
      const wanted = paths.filter(path => !reading.has(path))
      together = { paths, ready: new Set() }
      if (wanted.length) flightsFrom(wanted, signal => request()('/api/dashboard/documents?' + new URLSearchParams([['org', org], ...wanted.map(path => ['path', path])]), undefined, undefined, signal))
    },
    open(path?: string, eager = true, grid?: string, fresh = false, continued = false) {
      // What an earlier navigation read is not this one's, unless a list is opening the row it read.
      if (!continued) together = undefined
      if (path && opening?.path === path) {
        const prepared = opening
        return prepared.grid ? () => { if (opening === prepared) closeOpening() } : undefined
      }
      closeOpening()
      if (!path || !fresh && held.has(path) || (!eager && !reading.has(path))) return
      if (fresh) startOver(path)
      const controller = new AbortController()
      const result = currentRead(path, controller.signal).then(value => ({ value }), error => ({ error }))
      opening = { path, grid, controller, async take() {
        const outcome = await result
        if ('error' in outcome) throw outcome.error
        return outcome.value
      } }
      return () => { if (opening?.controller === controller) closeOpening() }
    },
    invalidate(scope: DocumentChange) {
      for (const path of new Set([...held.keys(), ...reading.keys(), ...[...listeners].map(item => item.path)])) {
        if (!affectedDocument(scope, path)) continue
        generations.set(path, ++changed)
        if (opening?.path === path) closeOpening()
        const outdated = reading.get(path)
        reading.delete(path)
        held.delete(path)
        together?.ready.delete(path)
        trimGeneration(path)
        outdated?.discard()
      }
    },
    refresh(scope: DocumentChange, returning?: ReadonlySet<string>) {
      for (const listener of listeners) {
        if (listener.id !== scope.writer && (!returning || returning.has(listener.path)) && affectedDocument(scope, listener.path)) listener.refresh()
      }
    },
    subscribe(id: symbol, path: string, refresh: () => void) {
      const subscription = { id, path, refresh }
      listeners.add(subscription)
      return () => { listeners.delete(subscription); trimGeneration(path) }
    },
    /** Track a host request that does not go through a document flight. */
    async foregroundRequest(request: () => Promise<unknown>) {
      foreground++
      try { return await request() } finally { finishForeground() }
    },
    /** Whether a foreground request is in flight. */
    busy: () => foreground > 0,
    /** `listener` hears when the last foreground request finishes. */
    whenQuiet(listener: () => void) {
      quiet.add(listener)
      return () => { quiet.delete(listener) }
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
      if (opening?.path === path || reading.has(path)) return currentRead(path)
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
