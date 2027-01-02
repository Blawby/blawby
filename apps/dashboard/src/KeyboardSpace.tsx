import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
// TextInput is read for the field that has the keyboard, never drawn.
// eslint-disable-next-line no-restricted-imports
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import type { Caret } from './catalog/caret'

/** Who measures again when the keyboard's space is laid out or its form scrolls. */
const Moved = createContext<Set<() => void> | null>(null)

/** Whether the keyboard has this surface's foot, so what the content keeps clear down there (the tab bar, the device's inset) is under the keyboard already. */
export const KeyboardUp = createContext(false)

/**
 * A surface's content in the space the device's keyboard leaves it, so a pinned footer, a composer or a sheet's foot stands on the keyboard. The
 * shell wraps its panes in one and every modal has its own (Dialog.tsx); the browser moves its page itself.
 */
export function KeyboardSpace({ pageSheet = false, idle = false, children }: {
  /** The surface is an iPhone's page sheet, which ends at the screen's bottom and whose own window coordinates start at the sheet's top. */
  pageSheet?: boolean
  /** Another surface has the keyboard. */
  idle?: boolean
  children: React.ReactNode
}) {
  const window = useWindowDimensions()
  const [top, setTop] = useState(0)
  const [surfaceBottom, setSurfaceBottom] = useState(0)
  const [keyboardTop, setKeyboardTop] = useState<number>()
  const content = useRef<React.ComponentRef<typeof View>>(null)
  const moved = useRef(new Set<() => void>()).current
  useLayoutEffect(() => {
    if (Platform.OS === 'web') return
    if (Platform.OS === 'android') {
      const shown = Keyboard.addListener('keyboardDidShow', event => setKeyboardTop(event.endCoordinates.screenY))
      const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboardTop(undefined))
      return () => { shown.remove(); hidden.remove() }
    }
    const shown = Keyboard.addListener('keyboardWillShow', event => {
      Keyboard.scheduleLayoutAnimation(event)
      // With Prefer Cross-Fade Transitions, a keyboard moving away can report zero.
      setKeyboardTop(event.endCoordinates.screenY || undefined)
    })
    const hidden = Keyboard.addListener('keyboardWillHide', event => {
      Keyboard.scheduleLayoutAnimation(event)
      setKeyboardTop(undefined)
    })
    return () => { shown.remove(); hidden.remove() }
  }, [])
  if (Platform.OS === 'web') return children
  const body = <View ref={content} collapsable={false} onLayout={() => moved.forEach(measure => measure())} style={{ flex: 1, minHeight: 0 }}>
    <Moved.Provider value={moved}>{children}</Moved.Provider>
  </View>
  if (Platform.OS === 'ios') {
    // Autofocus can show the keyboard before the safe area moves this surface. Either change recomputes the overlap.
    const bottom = pageSheet ? window.height : surfaceBottom
    const paddingBottom = idle || keyboardTop === undefined ? 0 : Math.max(0, bottom - keyboardTop)
    return <View style={{ flex: 1, minHeight: 0, paddingBottom }}
      onLayout={({ nativeEvent: { layout } }) => {
        if (!pageSheet) content.current?.measure((_x, _y, _width, _height, _pageX, pageY) => setSurfaceBottom(pageY + layout.height))
      }}>
      <KeyboardUp.Provider value={paddingBottom > 0}>{body}</KeyboardUp.Provider>
    </View>
  }
  return <KeyboardAvoidingView behavior="padding" enabled={!idle} keyboardVerticalOffset={top} style={{ flex: 1, minHeight: 0 }}
    onLayout={({ nativeEvent: { layout } }) => {
      content.current?.measure((_x, _y, _width, _height, _pageX, pageY) => setTop(pageY - layout.y))
    }}>
    <KeyboardUp.Provider value={!idle && keyboardTop !== undefined}>{body}</KeyboardUp.Provider>
  </KeyboardAvoidingView>
}

/** Where the control a panel hangs from is in the window while the panel is open, measured again when the keyboard leaves or returns: the content around the control moves with it. The panel takes the keyboard from the field that had it, which the form would otherwise scroll back to. */
export function useAnchor(anchor: React.RefObject<React.ComponentRef<typeof View> | null>, open: boolean) {
  const { width, height } = useWindowDimensions()
  const moved = useContext(Moved)
  const [at, setAt] = useState<{ x: number; y: number; width: number; height: number }>()
  useLayoutEffect(() => {
    if (!open) return setAt(undefined)
    if (Platform.OS !== 'web') Keyboard.dismiss()
    const measure = () => anchor.current?.measureInWindow((x, y, w, h) => setAt({ x, y, width: w, height: h }))
    measure()
    moved?.add(measure)
    return () => { moved?.delete(measure) }
  }, [open, anchor, width, height, moved])
  return at
}

type Editing = { view: React.ComponentRef<typeof View>; caret: Caret }
const FollowCaret = createContext<((editing: Editing | null) => void) | null>(null)

/** An editor that is a web page (RichText, TokenText): its caret stays in view as the field being typed in does. */
export function CaretInView({ children }: { children(onCaret: (caret: Caret | null) => Promise<void>): React.ReactNode }) {
  const follow = useContext(FollowCaret)
  const view = useRef<React.ComponentRef<typeof View>>(null)
  return <View ref={view} collapsable={false}>{children(async caret => follow?.(caret && view.current ? { view: view.current, caret } : null))}</View>
}

/** A field of several lines is taller than the room the keyboard leaves: it says where its caret is, and the screen's scroll keeps that in view. */
export const useCaretFollow = () => useContext(FollowCaret)

/** The scroll of a screen with fields. When the keyboard shortens it, the field being typed in stays in view; the browser does that itself. */
export function FieldScroll({ ref, onLayout, onScroll, onContentSizeChange, ...props }: React.ComponentProps<typeof ScrollView>) {
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const height = useRef(0)
  const offset = useRef(0)
  const editing = useRef<Editing | null>(null)
  const moved = useContext(Moved)
  const attach = useCallback((node: React.ComponentRef<typeof ScrollView> | null) => {
    scroll.current = node
    if (typeof ref === 'function') return ref(node)
    if (ref) ref.current = node
  }, [ref])
  const show = useCallback(() => {
    const content = scroll.current?.getInnerViewRef()
    if (!content) return
    const between = (least: number, lowest: number) => {
      if (offset.current < least || offset.current > lowest) scroll.current?.scrollTo({ y: Math.max(0, Math.min(least, lowest)), animated: true })
    }
    const field = TextInput.State.currentlyFocusedInput()
    // A field that told where its caret is follows the caret, not its own edges: all of it may not fit.
    if (field && content.contains(field) && editing.current?.view !== (field as unknown)) field.measureLayout(content, (_x, y, _width, tall) => between(y + tall + 16 - height.current, y - 16))
    else if (editing.current) {
      const { view, caret } = editing.current
      view.measureLayout(content, (_x, y) => {
        const least = y + caret.bottom + 16 - height.current
        // From the editor's own top when the caret shows from there, so nothing above it is cut through.
        if (offset.current < least && least <= y - 4) scroll.current?.scrollTo({ y: y - 4, animated: true })
        else between(least, y + caret.top - 16)
      })
    }
  }, [])
  const follow = useCallback((next: Editing | null) => { editing.current = next; if (next) show() }, [show])
  // An iPhone animates the scroll shorter after reporting its new height, and holds an offset asked for meanwhile to the room it still has: once
  // the keyboard is up, look again.
  useEffect(() => {
    if (Platform.OS !== 'ios') return
    const shown = Keyboard.addListener('keyboardDidShow', show)
    return () => shown.remove()
  }, [show])
  if (Platform.OS === 'web') return <ScrollView ref={ref} onLayout={onLayout} onScroll={onScroll} onContentSizeChange={onContentSizeChange} {...props} />
  return <FollowCaret.Provider value={follow}><ScrollView {...props} ref={attach} scrollEventThrottle={props.scrollEventThrottle ?? 16}
    onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; moved?.forEach(measure => measure()); onScroll?.(event) }}
    onLayout={event => {
      const room = event.nativeEvent.layout.height
      const shorter = room < height.current
      height.current = room
      onLayout?.(event)
      if (shorter) show()
    }}
    // A line added at the foot of a long field is only reachable once the content has grown to hold it.
    onContentSizeChange={(width, tall) => { onContentSizeChange?.(width, tall); if (editing.current) show() }} /></FollowCaret.Provider>
}
