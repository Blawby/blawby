import React, { useCallback, useRef, useState } from 'react'
// TextInput is read for the field that has the keyboard, never drawn.
// eslint-disable-next-line no-restricted-imports
import { KeyboardAvoidingView, Platform, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { initialWindowMetrics } from 'react-native-safe-area-context'

/**
 * A surface's content in the space the device's keyboard leaves it, so a pinned footer, a composer or a sheet's foot stands on the keyboard. The
 * shell wraps its panes in one and every modal has its own (Dialog.tsx); the browser moves its page itself.
 */
export function KeyboardSpace({ pageSheet = false, foot = 0, idle = false, children }: {
  /** The surface is an iOS page sheet, whose own window coordinates start at the sheet's top. */
  pageSheet?: boolean
  /** Empty space the content already keeps at its foot (the home indicator's), which the keyboard may cover. */
  foot?: number
  /** Another surface has the keyboard. */
  idle?: boolean
  children: React.ReactNode
}) {
  const window = useWindowDimensions()
  // Where the surface starts on the screen the keyboard is measured on.
  const [top, setTop] = useState(0)
  const content = useRef<React.ComponentRef<typeof View>>(null)
  if (Platform.OS === 'web') return children
  return <KeyboardAvoidingView behavior="padding" enabled={!idle} keyboardVerticalOffset={top - foot} style={{ flex: 1, minHeight: 0 }}
    onLayout={({ nativeEvent: { layout } }) => {
      if (pageSheet && Platform.OS === 'ios') setTop(window.height - layout.height)
      else content.current?.measure((_x, _y, _width, _height, _pageX, pageY) => setTop(pageY - layout.y))
    }}>
    <View ref={content} style={{ flex: 1, minHeight: 0 }}>{children}</View>
  </KeyboardAvoidingView>
}

/** The space a sheet that reaches the screen's foot still keeps for the home indicator once the keyboard has lifted it: Android's SafeAreaView drops it. */
export const footInset = Platform.OS === 'ios' ? initialWindowMetrics?.insets.bottom ?? 0 : 0

/** The scroll of a screen with fields. When the keyboard shortens it, the field being typed in stays in view; the browser does that itself. */
export function FieldScroll({ ref, onLayout, onScroll, ...props }: React.ComponentProps<typeof ScrollView>) {
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const height = useRef(0)
  const offset = useRef(0)
  const attach = useCallback((node: React.ComponentRef<typeof ScrollView> | null) => {
    scroll.current = node
    if (typeof ref === 'function') return ref(node)
    if (ref) ref.current = node
  }, [ref])
  if (Platform.OS === 'web') return <ScrollView ref={ref} onLayout={onLayout} onScroll={onScroll} {...props} />
  return <ScrollView {...props} ref={attach} scrollEventThrottle={props.scrollEventThrottle ?? 16}
    onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; onScroll?.(event) }}
    onLayout={event => {
      const room = event.nativeEvent.layout.height
      const shorter = room < height.current
      height.current = room
      onLayout?.(event)
      const field = TextInput.State.currentlyFocusedInput()
      const content = scroll.current?.getInnerViewRef()
      if (!shorter || !field || !content?.contains(field)) return
      field.measureLayout(content, (_x, y, _width, tall) => {
        const lowest = y - 16, least = y + tall + 16 - room
        if (offset.current < least || offset.current > lowest) scroll.current?.scrollTo({ y: Math.max(0, Math.min(least, lowest)), animated: true })
      })
    }} />
}
