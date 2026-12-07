import { useSyncExternalStore } from 'react'

const none = () => () => {}

/**
 * False while React hydrates the server's markup, true once the browser draws for itself, and from the first pass on a screen the server never drew.
 * What only a device can know (its stored appearance) and what draws outside the page (a `Modal`'s portal) waits for it: the hydrating pass must
 * match the server's markup.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(none, () => true, () => false)
}
