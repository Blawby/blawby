import React, { type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Modal as NativeModal, Platform, type ModalProps } from 'react-native'
import { KeyboardSpace } from './KeyboardSpace'

/**
 * The dashboard's modal. When it closes, focus goes back to the control that opened it; when that control is gone or
 * can't take focus, to the title of the pane it was in, so the keyboard is never left on the page with no panel to act on.
 */
/** The dialogs showing now. Escape belongs to the topmost layer: a pane or grid under an open dialog leaves it alone. */
const showing = new Set<object>()
export const dialogOpen = () => showing.size > 0
export const DialogsHidden = createContext(false)

/**
 * The one surface a centred dialog sits on: the raised card colour with its edge, over the scrim, so it never reads as the page it covers (in
 * dark mode the page colour under the scrim is the same as the page colour).
 */
export const dialogSurface = (ink: { card: string; border: string }) => ({
  gap: 12, padding: 20, borderRadius: 16, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card, maxWidth: 480, width: '100%' as const, alignSelf: 'center' as const,
})

/**
 * iOS presents one modal at a time from the app's root and refuses another while one is up or still leaving: the refused one never shows and its
 * empty host takes every touch. So the dashboard's top-level modals take turns. Each modal that wants to show joins the line; only the first is
 * passed to iOS. From the commit that hands it to iOS (React Native starts the presentation then, before onShow) it holds its turn until iOS
 * reports it dismissed; a turn that stops wanting to show while still waiting is given up at once. A modal opened from inside another is
 * presented by that one, so it does not wait.
 */
type Scope = { parent?: Scope }
type Turn = { scope: Scope | undefined; handed: boolean }
const line: Turn[] = []
const watchers = new Set<() => void>()
const changed = () => { for (const watcher of watchers) watcher() }
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
const leave = (turn: Turn) => {
  const at = line.indexOf(turn)
  if (at < 0) return
  line.splice(at, 1)
  changed()
}
const takesTurns = Platform.OS === 'ios'
/** A routed sheet owns its scroll. A dialog also owns the native modal presenting its nested dialogs. */
export const InModal = createContext<'sheet' | 'dialog' | false>(false)
/** A dialog is showing, so the keyboard is its own and not the screen's under it. */
export const useDialogOpen = () => useSyncExternalStore(watch, dialogOpen)
/** A scoped dialog keeps its pane and route mounted until iOS finishes dismissing it. */
export const ModalScope = createContext<Scope | undefined>(undefined)
export const useScopeModalShown = (scope: Scope) => useSyncExternalStore(watch, () => {
  const first = line[0]
  for (let owner = first?.handed ? first.scope : undefined; owner; owner = owner.parent) {
    if (owner === scope) return true
  }
  return false
})

/** Children may be a function, so a closed modal builds nothing: it is called only while the modal wants to show. */
export function Modal({ visible: requested = true, onDismiss, onShow, children, ...props }: Omit<ModalProps, 'children'> & { children?: ReactNode | (() => ReactNode) }) {
  const hidden = useContext(DialogsHidden)
  const scope = useContext(ModalScope)
  const nested = useContext(InModal) === 'dialog'
  const waits = takesTurns && !nested
  const wants = requested && !hidden
  const self = useRef({}).current
  const turn = useRef<Turn>(undefined)
  // The turn handed to iOS: it holds the slot until iOS reports that presentation dismissed.
  const handed = useRef<Turn>(undefined)
  const first = useSyncExternalStore(watch, () => line[0])
  const visible = wants && (!waits || (turn.current !== undefined && first === turn.current))
  useLayoutEffect(() => {
    if (!waits) return
    if (wants && !turn.current) {
      turn.current = { scope, handed: false }
      line.push(turn.current)
      changed()
    } else if (!wants && turn.current) {
      const stopped = turn.current
      turn.current = undefined
      if (stopped !== handed.current) leave(stopped)
    }
  }, [scope, wants, waits])
  useLayoutEffect(() => {
    if (!visible || !turn.current || turn.current.handed) return
    turn.current.handed = true
    handed.current = turn.current
    changed()
  }, [visible])
  useEffect(() => () => {
    for (const held of [turn.current, handed.current]) if (held) leave(held)
    turn.current = undefined
    handed.current = undefined
  }, [])
  // While it leaves, the modal keeps drawing what it held, so a dialog its owner has emptied still animates out with its content.
  // Each opening is a new instance of the content, so a modal opened again starts fresh. It is built only while the modal is on screen: one
  // reopened while its last opening is still leaving keeps drawing the old instance until its own turn comes.
  const opening = useRef({ count: 0, wanted: false })
  if (wants && !opening.current.wanted) opening.current.count++
  opening.current.wanted = wants
  const kept = useRef<ReactNode>(null)
  if (visible) kept.current = <React.Fragment key={opening.current.count}>{typeof children === 'function' ? children() : children}</React.Fragment>
  const opener = useRef<{ element: HTMLElement | null; pane: string | undefined }>(undefined)
  const cancelRestore = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    if (!visible) return
    showing.add(self)
    changed()
    return () => { showing.delete(self); changed() }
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
    const stillWaiting = () => document.activeElement === fallback || document.activeElement === document.body
    const focusMoved = () => { if (!stillWaiting()) cancel() }
    const enabled = () => {
      if (button.matches(':disabled')) return
      cancel()
      if (button.isConnected && stillWaiting()) button.focus()
    }
    const observer = new MutationObserver(enabled)
    const cancel = () => {
      observer.disconnect()
      document.removeEventListener('focusin', focusMoved)
      cancelRestore.current = undefined
    }
    cancelRestore.current = cancel
    // Finish the focus trap's dismissal before watching for another control taking focus.
    queueMicrotask(() => {
      if (cancelRestore.current !== cancel) return
      if (!button.isConnected || !stillWaiting()) { cancel(); return }
      document.addEventListener('focusin', focusMoved)
      observer.observe(button, { attributes: true, attributeFilter: ['disabled'] })
      enabled()
    })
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
  return <NativeModal visible={visible} {...props}
    onShow={onShow}
    onDismiss={() => {
      const done = handed.current
      handed.current = undefined
      // Dismissed while still wanted (a swipe): nothing of it is on screen, so its turn ends as soon as its owner closes it.
      if (done && done === turn.current) done.handed = false
      else if (done) leave(done)
      restore()
      onDismiss?.()
    }}>
    <InModal.Provider value="dialog"><KeyboardSpace pageSheet={props.presentationStyle === 'pageSheet'}>{kept.current}</KeyboardSpace></InModal.Provider>
  </NativeModal>
}
