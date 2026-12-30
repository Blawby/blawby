import React from 'react'
import { ActivityIndicator, View, type DimensionValue } from 'react-native'
import { Text } from '../Typography'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { FailureCard } from '../FailureCard'
import type { DashboardProps } from '../host'
import { inkOf } from '../ink'

export function CatalogReadPlaceholder({ unread, unreadable, retry, scheme, origin, inset = 0 }: {
  unread: string; unreadable?: DashboardProps['unreadable']; retry(): void; scheme?: string | null; origin: string; inset?: DimensionValue
}) {
  if (!unread) return <ActivityIndicator />
  if (!unreadable) return <Text accessibilityRole="alert" style={{ padding: 16 }}>{unread}</Text>
  return <View style={{ padding: 16, paddingHorizontal: inset || 16 }}>
    <FailureCard failure={{ ...unreadable, message: unread, retry }} ink={inkOf(dashboardPresentation, scheme === 'dark' ? 'dark' : 'light')} origin={origin} />
  </View>
}
