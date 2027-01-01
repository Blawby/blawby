import { startTransition, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DocumentChange } from '../../../../shared/dashboard-document-change'
import type { DashboardProps, RefreshReason } from '../host'
import { useMessage } from './ink'
import { useDeadline } from '../deadline'

export type CatalogDocumentProps = Pick<DashboardProps, 'host' | 'initialDocument' | 'served' | 'revalidate' | 'unreadable'> & {
  endpoint: string
  refreshOn?: (reason: RefreshReason | undefined, document: CatalogScreenDocument | undefined) => boolean
  /** A repeated document can still refresh data read outside its opening window. */
  trackReads?: boolean
}

/** Read the current catalog document once, including when another screen provides its renderer. */
export function useCatalogDocument({ host, endpoint, initialDocument, served, revalidate, refreshOn, trackReads }: CatalogDocumentProps) {
  const say = useMessage(undefined, host)
  const currentHost = useRef(host)
  currentHost.current = host
  const { subscribeRefresh } = host
  const seed = () => ({ endpoint, document: initialDocument === undefined ? undefined : served ? initialDocument as CatalogScreenDocument : catalogScreenDocumentSchema.parse(initialDocument), revision: 0 })
  const [current, setCurrent] = useState(seed)
  if (current.endpoint !== endpoint) setCurrent(seed())
  const [failure, setFailure] = useState<{ endpoint: string; message: string }>()
  const active = current?.endpoint === endpoint ? current : undefined
  const lastRead = useRef({ endpoint, value: initialDocument })
  if (lastRead.current.endpoint !== endpoint) lastRead.current = { endpoint, value: initialDocument }
  const raw = active?.document
  const latest = useRef(0)
  const reading = useRef<{ endpoint: string; mark: number; again: boolean; done: Promise<boolean> }>(undefined)
  const marks = useRef(0)
  // A read ends once its document is drawn: a save resolves with what it saved on screen, so a field is never written again against the record before it.
  const drawing = useRef<{ revision: number; drawn(): void }[]>([])
  useLayoutEffect(() => {
    const { revision } = current
    drawing.current = drawing.current.filter(entry => {
      if (entry.revision > revision) return true
      entry.drawn()
      return false
    })
  }, [current])
  const [visitNumber, renew] = useState(0)
  const visit = useMemo(() => new AbortController(), [endpoint, visitNumber])
  const mountedVisit = useRef<AbortController>(undefined)
  useLayoutEffect(() => {
    mountedVisit.current = visit
    return () => { mountedVisit.current = undefined }
  }, [visit])

  // A change announced during a read queues one more read. A save can join the read its own announcement has already begun.
  const refresh = useCallback((after = Number.POSITIVE_INFINITY): Promise<boolean> => {
    if (visit.signal.aborted) return Promise.resolve(false)
    const now = reading.current
    if (now?.endpoint === endpoint) { if (now.mark < after) now.again = true; return now.done }
    const entry = { endpoint, mark: marks.current, again: false, done: Promise.resolve(false) }
    reading.current = entry
    entry.done = (async () => {
      let refreshed: boolean
      try {
        do {
          refreshed = false
          entry.again = false
          entry.mark = marks.current
          const read = ++latest.current
          try {
            const value = await currentHost.current.request(endpoint, undefined, undefined, visit.signal)
            if (latest.current === read) {
              const changed = lastRead.current.value !== value
              if (changed || trackReads) {
                const document = changed ? catalogScreenDocumentSchema.parse(value) : undefined
                const shown = lastRead.current.value !== undefined
                lastRead.current = { endpoint, value }
                const drawn = new Promise<void>(resolve => drawing.current.push({ revision: read, drawn: resolve }))
                const update = () => setCurrent(previous => ({ endpoint, document: changed ? document : previous.document, revision: read }))
                if (shown) startTransition(update)
                else update()
                await drawn
              }
              setFailure(undefined)
              refreshed = true
            }
          } catch (cause) {
            if (latest.current === read) {
              setFailure({ endpoint, message: say(cause, 'document') })
            }
          }
        } while (entry.again && reading.current === entry)
        return refreshed
      } finally {
        if (reading.current === entry) reading.current = undefined
      }
    })()
    return entry.done
  }, [endpoint, say, trackReads, visit])
  const reload = useCallback(async () => { await refresh() }, [refresh])
  const saveAndRead = useCallback(async (change?: DocumentChange) => { const after = ++marks.current; currentHost.current.changed?.(change); return refresh(after) }, [refresh])
  const saved = useCallback(async (change?: DocumentChange) => { await saveAndRead(change) }, [saveAndRead])
  /** A saved change this screen closes on: what it was reading may no longer exist, so it stops waiting for it. */
  const left = (change?: DocumentChange, returnTo?: string) => {
    latest.current++
    visit.abort()
    reading.current = undefined
    const resume = () => {
      if (mountedVisit.current === visit) renew(number => number + 1)
    }
    try { host.changed?.(change, returnTo) } catch (cause) { resume(); throw cause }
    return resume
  }
  const edit = (update: (document: CatalogScreenDocument) => CatalogScreenDocument) => {
    setCurrent(previous => previous.endpoint === endpoint && previous.document ? { ...previous, document: update(previous.document) } : previous)
  }

  // A current first-paint document is already read. An earlier document is drawn and checked once on mount.
  const rendered = useRef(initialDocument !== undefined && !revalidate)
  const signalled = useEffectEvent((reason?: RefreshReason) => {
    if (reason === 'document') void refresh(0)
    else if (!raw?.thread && (!refreshOn || refreshOn(reason, raw))) void reload()
  })
  useEffect(() => {
    if (!rendered.current && !reading.current) void reload()
    rendered.current = false
    return () => {
      latest.current++
      reading.current = undefined
      // A document no longer shown here is not drawn: what waited for it goes on.
      for (const entry of drawing.current.splice(0)) entry.drawn()
    }
  }, [reload])
  useEffect(() => {
    const { signal } = visit
    if (signal.aborted) return
    const stop = subscribeRefresh(reason => signalled(reason))
    signal.addEventListener('abort', stop, { once: true })
    return () => {
      signal.removeEventListener('abort', stop)
      if (!signal.aborted) stop()
    }
  }, [subscribeRefresh, visit])
  useEffect(() => { setFailure(undefined) }, [endpoint])
  useDeadline(raw?.stale_at, () => void reload())

  return { raw, revision: current.revision, unread: failure?.endpoint === endpoint ? failure.message : '', reload, saved, saveAndRead, left, edit }
}
