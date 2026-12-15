import React from 'react'
import { Pressable, View } from 'react-native'
import { Text } from './Typography'
import { useRetryLabel } from './catalog/ink'

export function ReadFailure({ message, retry, color, label }: { message: string; retry(): void; color?: string; label?: string }) {
  const retryLabel = useRetryLabel() ?? label
  return <View style={{ gap: 8, alignItems: 'flex-start' }}>
    <Text accessibilityRole="alert" style={{ color }}>{message}</Text>
    {retryLabel ? <Pressable accessibilityRole="button" onPress={retry} style={{ paddingVertical: 8 }}>
      <Text style={{ color, textDecorationLine: 'underline' }}>{retryLabel}</Text>
    </Pressable> : null}
  </View>
}
