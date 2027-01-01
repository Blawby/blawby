import { useCallback, useEffect, useRef, useState } from 'react'
import { useMessage } from './catalog/ink'
import type { DashboardHost, RefreshReason } from './host'

/** Keep the document for this address drawn while a refresh reads its replacement. */
export function useScreenRead<T>(host: DashboardHost, path: string, decode: (raw: unknown) => T, initial?: unknown, accepts?: (reason?: RefreshReason) => boolean, unreadable?: string) {
  const say = useMessage(undefined, host)
  const key = JSON.stringify([host.apiBaseUrl, path])
  const [drawn, setDrawn] = useState(() => ({ key, value: initial === undefined ? undefined : decode(initial), revision: 0, error: '' }))
  // The first-paint document belongs to the address that mounted the screen.
  if (drawn.key !== key) setDrawn({ key, value: undefined, revision: 0, error: '' })
  const current = useRef({ host, decode, say, accepts, unreadable, seeded: drawn.value !== undefined })
  current.current = { host, decode, say, accepts, unreadable, seeded: drawn.value !== undefined }
  const active = useRef<() => Promise<void>>(undefined)
  const reload = useCallback(async () => { await active.current?.() }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let pending: Promise<void> | undefined
    let dirty = false
    function refresh() {
      if (pending) { dirty = true; return pending }
      pending = (async () => {
        do {
          dirty = false
          const reader = current.current
          try {
            const raw = await reader.host.request(path, 'GET', undefined, signal)
            if (signal.aborted) return
            const value = reader.decode(raw)
            setDrawn(previous => previous.key === key ? { key, value, revision: previous.revision + 1, error: '' } : previous)
          } catch (cause) {
            if (signal.aborted) return
            const error = reader.say(cause, 'document', reader.unreadable)
            setDrawn(previous => previous.key === key ? { ...previous, error } : previous)
          }
        } while (dirty && !signal.aborted)
      })().finally(() => { pending = undefined })
      return pending
    }
    active.current = refresh
    if (!current.current.seeded) void refresh()
    return () => {
      controller.abort()
      active.current = undefined
    }
  }, [key, path])
  const { subscribeRefresh } = host
  useEffect(() => subscribeRefresh(reason => {
    const accepts = current.current.accepts
    if (!accepts || accepts(reason)) void reload()
  }), [subscribeRefresh, reload])
  return { value: drawn.value, revision: drawn.revision, error: drawn.error, reload }
}
