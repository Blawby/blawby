import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Modal as NativeModal, Platform, type ModalProps } from 'react-native'

/**
 * The dashboard's modal. When it closes, focus goes back to the control that opened it; when that control is gone or
 * can't take focus, to the title of the pane it was in, so the keyboard is never left on the page with no panel to act on.
 */
/** The dialogs showing now. Escape belongs to the topmost layer: a pane or grid under an open dialog leaves it alone. */
const showing = new Set<object>()
export const dialogOpen = () => showing.size > 0
export const DialogsHidden = createContext(false)

/**
 * iOS presents one modal at a time from the app's root, and refuses another while one is up or still leaving: the refused one never shows and
 * its empty host takes every touch. A modal held here is presented or leaving until iOS reports it dismissed; one asked for meanwhile waits for
 * it. A modal opened from inside another is presented by that one, so it does not wait.
 */
const presented = new Set<object>()
const watchers = new Set<() => void>()
const changed = () => { for (const watcher of watchers) watcher() }
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
const queued = Platform.OS === 'ios'
const InModal = createContext(false)
/** A dashboard modal is presented or still leaving on iOS. */
export const useModalPresented = () => useSyncExternalStore(watch, () => presented.size > 0)

export function Modal({ visible: requested = true, onDismiss, children, ...props }: ModalProps) {
  const hidden = useContext(DialogsHidden)
  const self = useRef({}).current
  const nested = useContext(InModal)
  const waits = queued && !nested
  const blocked = useSyncExternalStore(watch, () => waits && !presented.has(self) && presented.size > 0)
  const visible = requested && !hidden && !blocked
  useLayoutEffect(() => {
    if (!waits || !visible || presented.has(self)) return
    presented.add(self)
    changed()
  }, [visible])
  const release = () => { if (presented.delete(self)) changed() }
  useEffect(() => release, [])
  const opener = useRef<{ element: HTMLElement | null; pane: string | undefined }>(undefined)
  const cancelRestore = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    if (!visible) return
    showing.add(self)
    return () => { showing.delete(self) }
  }, [visible])
  const restore = (waitForEnabled = true) => {
    const from = opener.current
    opener.current = undefined
    if (Platform.OS !== 'web' || !from) return
    // A sheet under the dialog takes focus for its first control as the dialog leaves: the opener takes it from there.
    if (from.element?.isConnected) from.element.focus()
    if (from.element && document.activeElement === from.element) return
    const panes = document.querySelectorAll<HTMLElement>('[data-shell-pane]')
    const title = ((from.pane && document.getElementById(from.pane)) || panes[panes.length - 1])?.querySelector<HTMLElement>('[role="heading"][tabindex="-1"]')
    title?.focus()
    // A confirmed request disables its opener while it saves. Restore focus when it can take it again.
    const button = from.element
    if (!waitForEnabled || !button?.isConnected || !button.matches(':disabled')) return
    const fallback = document.activeElement
    const observer = new MutationObserver(() => {
      if (button.matches(':disabled')) return
      cancel()
      if (button.isConnected && document.activeElement === fallback) button.focus()
    })
    const cancel = () => {
      observer.disconnect()
      document.removeEventListener('focusin', cancel)
      cancelRestore.current = undefined
    }
    cancelRestore.current = cancel
    document.addEventListener('focusin', cancel, { once: true })
    observer.observe(button, { attributes: true, attributeFilter: ['disabled'] })
  }
  // Read before the modal's children commit, since a child can focus itself during that commit.
  const beforeShow = useMemo(() => {
    if (Platform.OS !== 'web' || !visible || typeof document === 'undefined') return
    const element = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    return { element, pane: element?.closest<HTMLElement>('[data-shell-pane]')?.id || undefined }
  }, [visible])
  useLayoutEffect(() => {
    if (beforeShow) {
      cancelRestore.current?.()
      opener.current = beforeShow
    }
  }, [beforeShow])
  // A modal taken off the screen while open never reports its dismissal.
  useEffect(() => () => { cancelRestore.current?.(); queueMicrotask(() => restore(false)) }, [])
  return <NativeModal visible={visible} onDismiss={() => { release(); restore(); onDismiss?.() }} {...props}>
    <InModal.Provider value>{children}</InModal.Provider>
  </NativeModal>
}
