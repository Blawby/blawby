import React, { useState } from 'react'
import { Platform, RefreshControl } from 'react-native'

/** The pull that reads a screen's document again, in the apps; the browser reloads its page. `reading` is true until the read is answered. */
export const pullControl = (reading: boolean, read: () => void, color: string | undefined) =>
  Platform.OS === 'web' ? undefined : <RefreshControl refreshing={reading} onRefresh={read} tintColor={color} colors={color ? [color] : undefined} />

export function usePull(read: () => Promise<void>, color: string | undefined) {
  const [reading, setReading] = useState(false)
  return pullControl(reading, () => { setReading(true); void read().finally(() => setReading(false)) }, color)
}
