import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { Modal as NativeModal, Platform, type ModalProps } from 'react-native'

/**
 * The dashboard's modal. When it closes, focus goes back to the control that opened it; when that control is gone or
 * can't take focus yet, to the title of the pane it was in, so the keyboard is never left on the page with no panel to act on.
 */
export function Modal({ visible = true, onDismiss, ...props }: ModalProps) {
  const opener = useRef<{ element: HTMLElement | null; pane: string | undefined }>(undefined)
  const restore = () => {
    const from = opener.current
    opener.current = undefined
    if (Platform.OS !== 'web' || !from || (document.activeElement && document.activeElement !== document.body)) return
    const lost = () => !document.activeElement || document.activeElement === document.body
    const element = from.element?.isConnected ? from.element : undefined
    element?.focus()
    if (!lost()) return
    const panes = document.querySelectorAll<HTMLElement>('[data-shell-pane]')
    const title = ((from.pane && document.getElementById(from.pane)) || panes[panes.length - 1])?.querySelector<HTMLElement>('[role="heading"][tabindex="-1"]')
    title?.focus()
    if (!element) return
    // The opener is disabled while what it confirmed is written: it takes focus back when it is enabled, unless the reader has moved on.
    const enabled = new MutationObserver(() => {
      if (element.isConnected && (lost() || document.activeElement === title)) element.focus()
      if (!element.isConnected || document.activeElement !== title) enabled.disconnect()
    })
    enabled.observe(element, { attributes: true, attributeFilter: ['disabled'] })
  }
  // Read before the modal takes focus for itself.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !visible) return
    const element = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    opener.current = { element, pane: element?.closest<HTMLElement>('[data-shell-pane]')?.id || undefined }
  }, [visible])
  // A modal taken off the screen while open never reports its dismissal.
  useEffect(() => () => queueMicrotask(restore), [])
  return <NativeModal visible={visible} onDismiss={() => { restore(); onDismiss?.() }} {...props} />
}
