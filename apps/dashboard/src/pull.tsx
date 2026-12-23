import React, { useState } from 'react'
import { Platform, RefreshControl } from 'react-native'

/**
 * The pull that reads a screen's document again, in the apps; the browser reloads its page. `reading` is true until the read is answered. Without a
 * color the screen draws the indicator itself, as a grid wider than the screen must: the control centres its own on the whole width.
 */
export const pullControl = (reading: boolean, read: () => void, color: string | undefined) => {
  if (Platform.OS === 'web') return undefined
  return color ? <RefreshControl refreshing={reading} onRefresh={read} tintColor={color} colors={[color]} />
    : <RefreshControl refreshing={reading} onRefresh={read} tintColor="transparent" progressViewOffset={-200} />
}

export function usePull(read: () => Promise<void>, color?: string) {
  const [reading, setReading] = useState(false)
  return { reading, control: pullControl(reading, () => { setReading(true); void read().finally(() => setReading(false)) }, color) }
}
