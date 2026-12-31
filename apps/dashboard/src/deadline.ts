import { useEffect, useEffectEvent } from 'react'

/** Refreshes a screen when its document's `stale_at` passes. */
export function useDeadline(staleAt: string | undefined, due: () => void, key?: string) {
  const onDue = useEffectEvent(due)
  useEffect(() => {
    if (!staleAt) return
    const timer = setTimeout(() => onDue(), Math.max(0, Date.parse(staleAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [staleAt, key])
}
