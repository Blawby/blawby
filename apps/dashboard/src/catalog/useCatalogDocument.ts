import { useCallback, useEffect, useRef, useState } from 'react'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DocumentChange } from '../../../../shared/dashboard-document-change'
import type { DashboardProps } from '../host'
import { accessLost, useMessage } from './ink'

export type CatalogDocumentProps = Pick<DashboardProps, 'host' | 'initialDocument' | 'served' | 'revalidate' | 'unreadable'> & { endpoint: string }

/** Read the current catalog document once, including when another screen provides its renderer. */
export function useCatalogDocument({ host, endpoint, initialDocument, served, revalidate }: CatalogDocumentProps) {
  const say = useMessage(undefined, host)
  const currentHost = useRef(host)
  currentHost.current = host
  const { subscribeRefresh } = host
  const [current, setCurrent] = useState<{ endpoint: string; document: CatalogScreenDocument; revision: number } | undefined>(() =>
    initialDocument === undefined ? undefined : { endpoint, document: served ? initialDocument as CatalogScreenDocument : catalogScreenDocumentSchema.parse(initialDocument), revision: 0 })
  const [failure, setFailure] = useState<{ endpoint: string; message: string }>()
  const active = current?.endpoint === endpoint ? current : undefined
  const drawn = useRef(active?.endpoint)
  drawn.current = active?.endpoint
  const raw = active?.document
  const latest = useRef(0)
  const reading = useRef<{ endpoint: string; mark: number; again: boolean; done: Promise<void> }>(undefined)
  const marks = useRef(0)

  // A change announced during a read queues one more read. A save can join the read its own announcement has already begun.
  const reload = useCallback((after = Number.POSITIVE_INFINITY): Promise<void> => {
    const now = reading.current
    if (now?.endpoint === endpoint) { if (now.mark < after) now.again = true; return now.done }
    const entry = { endpoint, mark: marks.current, again: false, done: Promise.resolve() }
    reading.current = entry
    entry.done = (async () => {
      do {
        entry.again = false
        entry.mark = marks.current
        const read = ++latest.current
        try {
          const document = catalogScreenDocumentSchema.parse(await currentHost.current.request(endpoint))
          if (latest.current === read) { drawn.current = endpoint; setCurrent({ endpoint, document, revision: read }); setFailure(undefined) }
        } catch (cause) {
          if (latest.current === read) {
            const lost = accessLost(cause)
            if (lost) setCurrent(undefined)
            setFailure({ endpoint, message: say(cause, !lost && drawn.current === endpoint ? 'read' : undefined) })
          }
        }
      } while (entry.again && reading.current === entry)
      if (reading.current === entry) reading.current = undefined
    })()
    return entry.done
  }, [endpoint, say])
  const saved = useCallback(async (change?: DocumentChange) => { const after = ++marks.current; currentHost.current.changed?.(change); await reload(after) }, [reload])
  const edit = (update: (document: CatalogScreenDocument) => CatalogScreenDocument) => {
    setCurrent(previous => previous?.endpoint === endpoint ? { ...previous, document: update(previous.document) } : previous)
  }

  // A current first-paint document is already read. An earlier document is drawn and checked once on mount.
  const rendered = useRef(initialDocument !== undefined && !revalidate)
  const threaded = useRef(false)
  threaded.current = Boolean(raw?.thread)
  useEffect(() => {
    if (!rendered.current) void reload()
    rendered.current = false
    return () => { latest.current++; reading.current = undefined }
  }, [reload])
  useEffect(() => subscribeRefresh(reason => {
    if (reason === 'document') void reload(0)
    else if (!threaded.current) void reload()
  }), [subscribeRefresh, reload])
  useEffect(() => { setFailure(undefined) }, [endpoint])
  const refreshSeconds = raw?.filters?.find(filter => filter.value === raw.active_filter)?.document?.refresh_interval_seconds
  useEffect(() => {
    if (!refreshSeconds) return
    const timer = setInterval(() => void reload(), refreshSeconds * 1000)
    return () => clearInterval(timer)
  }, [refreshSeconds, reload])

  return { raw, revision: active?.revision, unread: failure?.endpoint === endpoint ? failure.message : '', reload, saved, edit }
}
