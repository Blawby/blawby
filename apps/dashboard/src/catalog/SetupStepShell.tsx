import React, { useEffect, useRef } from 'react'
import { AccessibilityInfo, findNodeHandle, Platform, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogInk } from './ink'

export function SetupStepHeading({ title, detail, ink }: { title: string; detail?: string; ink: CatalogInk }) {
  const heading = useRef<React.ComponentRef<typeof Text>>(null)
  const previous = useRef(title)
  useEffect(() => {
    if (previous.current === title) return
    previous.current = title
    if (Platform.OS === 'web') (heading.current as unknown as HTMLElement | null)?.focus()
    else {
      const node = findNodeHandle(heading.current)
      if (node) AccessibilityInfo.setAccessibilityFocus(node)
    }
  }, [title])
  return <View style={{ gap: 8, paddingTop: 16 }}>
    <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1} dynamicTypeRamp="title1"
      style={{ color: ink.text, fontSize: 30, lineHeight: 38, fontWeight: '600' as const }}>{title}</Text>
    {detail ? <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24 }}>{detail}</Text> : null}
  </View>
}

export function SetupStepProgress({ label, text, step, total, ink, segmented }: { label: string; text: string; step: number; total: number; ink: CatalogInk; segmented?: boolean }) {
  return <View accessibilityRole="progressbar" accessibilityLabel={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={step} aria-valuetext={text}
    accessibilityValue={{ min: 0, max: total, now: step, text }}
    style={{ flexDirection: 'row', height: 4, gap: segmented ? 4 : 0, backgroundColor: segmented ? undefined : ink.border }}>
    {segmented ? Array.from({ length: total }, (_, index) => <View key={index} style={{ flex: 1, backgroundColor: index < step ? ink.text : ink.border }} />) : <View style={{ width: `${100 * step / total}%`, backgroundColor: ink.text }} />}
  </View>
}
