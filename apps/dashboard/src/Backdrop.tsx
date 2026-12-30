import React from 'react'
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native'

/**
 * The dimmed page behind a sheet or dialog; a tap on it closes what is open. It is not a control: the web's focus trap moves focus to the first
 * element that takes it, and a backdrop that took it would hold the keyboard and draw a focus ring around the whole screen.
 */
export function Backdrop({ onPress, color, disabled }: { onPress(): void; color: string; disabled?: boolean }) {
  const { height } = useWindowDimensions()
  // It stays under the keyboard, whose corners show it, when the sheet over it moves up (KeyboardSpace).
  return <View onStartShouldSetResponder={() => !disabled} onResponderRelease={onPress} style={[StyleSheet.absoluteFill, Platform.OS !== 'web' && { bottom: -height }, { backgroundColor: color }]} />
}
