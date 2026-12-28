import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useMessage } from '../catalog/ink'
import { EmptyPanel } from '../catalog/Chrome'
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import {
  homeCalendarBookingSearchSchema, type HomeCalendarBookingSearch, type HomeCalendarViewport,
} from '../../../../shared/home-calendar-viewport'

type SearchPage = HomeCalendarBookingSearch
type SearchState = {
  bookings: SearchPage['bookings']
  nextOffset: number | null
  loading: boolean
  failure?: { offset: number; message: string }
}

export function BookingSearch({ query, revision, operation, read, colors, retry, fill, inventoryLoading, dayLabel, open, onSearch }: {
  query: string
  onSearch?: (query: string) => void
  /** A new read of the calendar's document: the same query searches again, keeping the results it shows until the new ones land. */
  revision: number
  operation: HomeCalendarViewport['booking_search']
  read: (path: string, signal: AbortSignal) => Promise<unknown>
  colors: HomeCalendarViewport['presentation']['theme']['light']
  retry: string
  fill: boolean
  inventoryLoading: boolean
  dayLabel: (day: string) => string
  open: (booking: SearchPage['bookings'][number]) => void
}) {
  const say = useMessage()
  const [result, setResult] = useState<SearchState>({ bookings: [], nextOffset: null, loading: true })
  const pending = useRef<AbortController | null>(null)
  const load = useCallback(async (offset: number) => {
    // A first page replaces whatever is in flight, so a More pressed before a new revision's read starts cannot hold that read back.
    if (pending.current && offset) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setResult(current => ({ ...current, loading: true, failure: undefined }))
    try {
      const [path, parameters] = operation.endpoint.split('?')
      const params = new URLSearchParams(parameters)
      params.set('q', query)
      if (offset) params.set('offset', String(offset))
      const page = homeCalendarBookingSearchSchema.parse(await read(path + '?' + params, controller.signal))
      if (page.pagination.next_offset !== null && page.pagination.next_offset <= offset) {
        throw new Error('Calendar search did not advance its cursor')
      }
      if (!controller.signal.aborted) setResult(current => ({
        bookings: offset ? [...current.bookings, ...page.bookings] : page.bookings,
        nextOffset: page.pagination.next_offset,
        loading: false,
      }))
    } catch (cause) {
      if (!controller.signal.aborted) setResult(current => ({
        ...current,
        loading: false,
        failure: { offset, message: say(cause, 'read', operation.error_label) },
      }))
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }, [operation.endpoint, operation.error_label, query, read, say])

  useEffect(() => {
    const timer = setTimeout(() => {
      onSearch?.(query)
      void load(0)
    }, 250)
    return () => {
      clearTimeout(timer)
      pending.current?.abort()
      pending.current = null
    }
  }, [load, revision, onSearch, query])

  const { bookings, nextOffset, loading, failure } = result
  if (!fill && !bookings.length && !loading && !failure) return null
  return <View testID="calendar-booking-search" style={[styles.results, fill ? styles.fill : styles.besideHomes, { borderColor: colors.border }]}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      {!!bookings.length && <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{operation.results_label}</Text>}
      {bookings.map(booking => <Pressable key={booking.booking_id} accessibilityRole={booking.to ? 'button' : undefined} disabled={!booking.to} onPress={() => open(booking)}
        testID={'calendar-booking-result-' + booking.booking_id}
        style={({ pressed }) => [styles.result, { borderColor: colors.border, backgroundColor: pressed ? colors.border : colors.background }]}>
        <View style={[styles.photo, { backgroundColor: colors.border }]}>
          {booking.image_url ? <Image accessible={false} source={{ uri: booking.image_url }} resizeMethod="resize" style={styles.photoImage} />
            : <Text style={[styles.resultTitle, { color: colors.text }]}>{Array.from(booking.product_name)[0]?.toLocaleUpperCase()}</Text>}
        </View>
        <View style={styles.resultText}>
          <Text style={[styles.resultTitle, { color: colors.text }]}>{booking.guest_name ?? booking.product_name}</Text>
          {booking.guest_name ? <Text numberOfLines={1} style={{ color: colors.secondary }}>{booking.product_name}</Text> : null}
          <Text style={{ color: colors.secondary }}>
            {[booking.end_day ? `${dayLabel(booking.day)} – ${dayLabel(booking.end_day)}` : dayLabel(booking.day), booking.status_label].filter(Boolean).join(' · ')}
          </Text>
        </View>
      </Pressable>)}
      {loading && <View accessibilityLiveRegion="polite" style={styles.state}>
        <ActivityIndicator color={colors.secondary} />
        <Text style={{ color: colors.secondary }}>{operation.loading_label}</Text>
      </View>}
      {failure && <View style={styles.state}>
        <Text accessibilityRole="alert" style={{ color: colors.text }}>
          {failure.message}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => { void load(failure.offset) }} style={styles.action}>
          <Text style={[styles.resultTitle, { color: colors.text }]}>{retry}</Text>
        </Pressable>
      </View>}
      {!loading && !failure && nextOffset !== null && <Pressable accessibilityRole="button" onPress={() => { void load(nextOffset) }} style={styles.action}>
        <Text style={[styles.resultTitle, { color: colors.text }]}>{operation.more_label}</Text>
      </Pressable>}
      {fill && !bookings.length && !loading && !failure && !inventoryLoading && <View style={styles.state}>
        <View accessibilityLiveRegion="polite"><EmptyPanel title={operation.empty_label.replace('{value_1}', query)} illustration={operation.empty_image} ink={colors} /></View>
      </View>}
    </ScrollView>
  </View>
}

const styles = StyleSheet.create({
  results: { minHeight: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  fill: { flex: 1 },
  besideHomes: { maxHeight: 210, flexShrink: 0 },
  content: { paddingHorizontal: 16, paddingBottom: 8 },
  heading: { fontWeight: '600', paddingVertical: 8 },
  // Each found booking is its own card, apart from the calendar behind it.
  result: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, marginBottom: 8, borderWidth: 1, borderRadius: 12 },
  photo: { width: 56, height: 56, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  photoImage: { width: '100%', height: '100%' },
  resultText: { flex: 1, minWidth: 0, gap: 3 },
  resultTitle: { fontWeight: '600' },
  action: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  state: { alignItems: 'center', gap: 6, paddingVertical: 12 },
})
