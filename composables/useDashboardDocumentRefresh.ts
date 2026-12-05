/** Active server documents declare how often their time-sensitive contents should be read. */
export function useDashboardDocumentRefresh(seconds: MaybeRefOrGetter<number | undefined>, refresh: () => Promise<unknown>) {
  if (import.meta.server) return
  watchEffect(onCleanup => {
    const interval = toValue(seconds)
    if (!interval) return
    const resume = () => { if (document.visibilityState === 'visible') void refresh() }
    const timer = window.setInterval(resume, interval * 1_000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    onCleanup(() => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
    })
  })
}
