import { useLayoutEffect, useRef, type ComponentProps } from 'react'
import { StyleSheet, Text as BrowserText, TextInput as BrowserTextInput } from 'react-native'

// The dashboard page sets the inherited face. Override React Native Web's
// top-level System reset and let nested text inherit the surrounding styles.
const styles = StyleSheet.create({ inherit: { fontFamily: 'inherit' } })

export function Text({ style, ...props }: ComponentProps<typeof BrowserText>) {
  return <BrowserText {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}

export function TextInput({ style, ...props }: ComponentProps<typeof BrowserTextInput>) {
  return <BrowserTextInput {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}

/**
 * A figure (an amount, a count) on one line, its type scaled down to fit its box rather than wrapped or cut, never below `minimumScale` of its size.
 * React Native Web does not implement `adjustsFontSizeToFit`, so the drawn text itself is measured: while it is wider than its box the
 * type is scaled by the shortfall, again when the box resizes or the face loads.
 */
export function Figure({ minimumScale = 0.4, style, children, ...props }: ComponentProps<typeof BrowserText> & { minimumScale?: number }) {
  const ref = useRef<HTMLElement>(null)
  const { fontSize = 14, lineHeight } = StyleSheet.flatten(style) ?? {}
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const size = (value: number) => {
      element.style.fontSize = `${value}px`
      if (typeof lineHeight === 'number') element.style.lineHeight = `${lineHeight * value / fontSize}px`
    }
    // The drawn text's own fractional width against the box's: whole-pixel scroll and client widths can be equal while the text is a fraction
    // wider and cut. The text ends at least a pixel inside.
    const range = document.createRange()
    const fit = () => {
      size(fontSize)
      for (let step = 0; step < 4; step++) {
        range.selectNodeContents(element)
        const text = Math.ceil(range.getBoundingClientRect().width), box = Math.floor(element.getBoundingClientRect().width) - 1
        if (text <= box) break
        const next = Math.max(fontSize * minimumScale, parseFloat(element.style.fontSize) * box / text)
        size(next)
        if (next === fontSize * minimumScale) break
      }
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element.parentElement ?? element)
    void document.fonts.ready.then(fit)
    return () => observer.disconnect()
  }, [children, fontSize, lineHeight, minimumScale])
  return <BrowserText {...props} ref={ref as never} numberOfLines={1} style={[styles.inherit, style]}>{children}</BrowserText>
}
