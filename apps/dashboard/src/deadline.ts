import { useEffect, useEffectEvent } from 'react'

/**
 * Refreshes a screen when its document's `stale_at` passes. A device clock can run ahead of the server's, so a refresh that
 * returns the same deadline is checked again a little later, up to about a minute, until a response moves or removes it.
 */
export function useDeadline(staleAt: string | undefined, due: () => void, key?: string) {
  const onDue = useEffectEvent(due)
  useEffect(() => {
    if (!staleAt) return
    let timer: ReturnType<typeof setTimeout>
    const arm = (attempt: number) => {
      const wait = Math.max(attempt ? 1000 * 2 ** (attempt - 1) : 0, Date.parse(staleAt) - Date.now())
      timer = setTimeout(() => {
        onDue()
        if (attempt < 6) arm(attempt + 1)
      }, wait)
    }
    arm(0)
    return () => clearTimeout(timer)
  }, [staleAt, key])
}
