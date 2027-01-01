import { ReadFailure } from '../ReadFailure'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { TextField } from '../FormControls'
import type { ThreadScreen } from '../../../../shared/catalog-screen'
import { pickupOrderStatus, shippingAddressLines, type OrderFulfillment } from '../../../../shared/goods'
import { formatMinorAmount } from '../../../../shared/prices'
import { formatCalendarDate, localDateAt } from '../../../../utils/timezone'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import type { ThreadWords } from './Thread'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
interface Order extends OrderFulfillment {
  id: string; number: number; location_title: string; timezone: string; location_address: string | null
  shipping_details: { name: string; phone: string | null; address: { line1: string; line2: string | null; city: string | null; state: string | null; postal_code: string | null; country: string } } | null
  shipping_rate_name: string | null; shipping_amount: number; currency: string; subtotal_amount: number; ship_by: string | null
  carrier: string | null; tracking_number: string | null; tracking_url: string | null
  payment: { id: string; captured_amount: number; refunded_amount: number; receipt_url: string | null } | null
  gift_voucher: { paid: number; refunded: number } | null
  lines: Array<{ id: string; title: string; variant_title: string | null; quantity: number; unit_amount: number; made_to_order_quantity: number }>
}
interface Capabilities { can_fulfill_order: boolean; can_mark_order_ready: boolean; can_read_payment: boolean }

/** The order a buyer's conversation is about: what was bought, where it goes and by when, what was paid, and the one action left. */
export function ThreadOrder({ data, host, ink, L, changed }: { data: ThreadScreen; host: DashboardHost; ink: CatalogInk; L: ThreadWords; changed(): Promise<void> }) {
  const say = useMessage(undefined, host)
  // The orders API reads the business from the address, as every dashboard request names it.
  const org = data.page.conversation.organization_slug
  const [order, setOrder] = useState<Order | null>(null)
  const [capabilities, setCapabilities] = useState<Capabilities>()
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [trackingUrl, setTrackingUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const fulfilled = useRef(0)
  const currentRead = useRef({ host, L, drawn: order !== null })
  currentRead.current = { host, L, drawn: order !== null }
  const { subscribeRefresh } = host
  const load = useCallback(async () => {
    const started = fulfilled.current
    const { host, L } = currentRead.current
    try {
      const result = await host.request(`/api/dashboard/orders?${new URLSearchParams({ org, conversation_id: data.conversation_id, include_email_delivery: '1' })}`)
      // A fulfillment finished while this read was in flight: its answer is older than the saved order.
      if (fulfilled.current !== started) return
      if (!isRecord(result) || !isRecord(result.capabilities)) throw new Error('Invalid order response')
      const next = result.order as Order | null
      setReadError(''); setOrder(next); setCapabilities(result.capabilities as unknown as Capabilities)
      if (!next) setError(L('cms.this_order_could_not_be_found'))
      else { setError(''); setOpen(was => was || (next.status === 'paid' && !next.fulfilled_at)) }
    } catch (cause) { setReadError(say(cause, 'read', L('cms.the_order_could_not_be_loaded'))) }
  }, [data.conversation_id, org, say])
  useEffect(() => { void load() }, [load])
  useEffect(() => subscribeRefresh(() => void load()), [subscribeRefresh, load])
  const failure = readError ? <ReadFailure message={readError} retry={() => void load()} color={ink.accent} label={L('cms.retry')} /> : null
  if (!order) return failure ?? (error ? <Text accessibilityRole="alert" style={{ color: ink.accent, marginHorizontal: 16 }}>{error}</Text> : null)
  const text = { color: ink.text } as const
  const money = (amount: number) => formatMinorAmount(amount, order.currency as Parameters<typeof formatMinorAmount>[1])
  const total = !order.gift_voucher && order.payment?.captured_amount || order.subtotal_amount + order.shipping_amount
  const day = (date: string) => formatCalendarDate(date, data.locale, { weekday: 'short', month: 'short', day: 'numeric' })
  const pickup = pickupOrderStatus(order)
  const status = order.status === 'cancelled' ? [L('shop.order_cancelled'), order.payment?.refunded_amount ? L('cms.refunded_value_1', { value_1: money(order.payment.refunded_amount) }) : null].filter(Boolean).join(' · ')
    : pickup && pickup !== 'shop.order_paid' ? L(pickup)
    : order.fulfilled_at ? L('shop.order_shipped')
    : [L('shop.order_paid'), order.ship_by ? L(order.delivery_method === 'shipping' ? 'cms_metadata.today.ship_by_date' : 'cms.order_ready_by_date', { date: day(order.ship_by) }) : null].filter(Boolean).join(' · ')
  const address = order.shipping_details ? [...shippingAddressLines(order.shipping_details), order.shipping_details.phone].filter(Boolean).join('\n') : null
  const canMarkReady = capabilities?.can_mark_order_ready === true
  const fulfil = async () => {
    if (trackingUrl.trim() && !/^https:\/\/[^\s/]+\.[^\s]+$/u.test(trackingUrl.trim())) { setError(L('cms.order_tracking_https')); return }
    setSaving(true); setError('')
    try {
      const action = canMarkReady ? 'ready' : 'fulfill'
      const saved = await host.request(`/api/dashboard/orders/${encodeURIComponent(order.id)}/${action}?${new URLSearchParams({ org })}`, 'POST', action === 'fulfill' ? { carrier: carrier.trim() || null, tracking_number: tracking.trim() || null, tracking_url: trackingUrl.trim() || null } : undefined)
      if (!isRecord(saved) || !isRecord(saved.order)) throw new Said(L('cms.the_order_could_not_be_updated'))
      fulfilled.current++
      setOrder(saved.order as unknown as Order)
      if (isRecord(saved.capabilities)) setCapabilities(saved.capabilities as unknown as Capabilities)
      await changed()
    } catch (cause) { setError(say(cause)) } finally { setSaving(false) }
  }
  const input = (value: string, set: (value: string) => void, label: string) => <TextField ink={ink} accessibilityLabel={label} placeholder={label} value={value} onChangeText={set} autoCapitalize="none" />
  const link = (label: string, to: string, presentation: 'external' | 'page') => <Text accessibilityRole="link" style={{ ...text, fontWeight: '500', textDecorationLine: 'underline' }} onPress={() => void host.openRoute({ to, presentation })}>{label}</Text>
  const blocked = saving || order.delivery_method === 'shipping' && !carrier.trim()
  return <View style={{ marginHorizontal: 16, marginBottom: 12, borderRadius: 12, backgroundColor: ink.card }}>
    {failure}
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ padding: 16, flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <View style={{ flex: 1 }}><Text style={{ ...text, fontSize: 16, fontWeight: '600' }}>{L('cms.order_value_1', { value_1: order.number })}</Text>
        <Text numberOfLines={1} style={{ color: ink.secondary }}>{order.fulfilled_at ? `${status} ${day(localDateAt(new Date(order.fulfilled_at), order.timezone))}` : status}</Text></View>
      <Text style={{ ...text, fontSize: 16, fontWeight: '600' }}>{money(total)}</Text>
    </Pressable>
    {open ? <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
      {!!error && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{error}</Text>}
      {order.lines.map(line => <View key={line.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
        <Text style={{ ...text, flex: 1 }}>{line.title}{line.variant_title ? ` · ${line.variant_title}` : ''} × {line.quantity}{line.made_to_order_quantity ? ` · ${L('cms.value_1_made_to_order', { value_1: line.made_to_order_quantity })}` : ''}</Text>
        <Text style={text}>{money(line.unit_amount * line.quantity)}</Text></View>)}
      {order.delivery_method === 'shipping' ? <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: ink.secondary }}>{L('cms.shipping_value_1', { value_1: order.shipping_rate_name ?? '' })}</Text><Text style={{ color: ink.secondary }}>{money(order.shipping_amount)}</Text></View> : null}
      {order.gift_voucher ? <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: ink.secondary }}>{L(order.gift_voucher.refunded ? 'gift_vouchers.returned' : 'gift_vouchers.paid_by_voucher')}</Text><Text style={{ color: ink.secondary }}>{money(order.gift_voucher.refunded || order.gift_voucher.paid)}</Text></View> : null}
      {order.payment?.refunded_amount ? <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ ...text, fontWeight: '500' }}>{L('cms.refunded')}</Text><Text style={{ ...text, fontWeight: '500' }}>{`−${money(order.payment.refunded_amount)}`}</Text></View> : null}
      {address ? <Text style={text}><Text style={{ fontWeight: '500' }}>{L('cms.ship_to')}</Text>{`\n${address}`}</Text>
        : order.delivery_method === 'pickup' ? <Text style={text}><Text style={{ fontWeight: '500' }}>{L('cms.pickup_at')}</Text>{` ${order.location_title}`}{order.location_address ? <Text style={{ color: ink.secondary }}>{`\n${order.location_address}`}</Text> : null}</Text> : null}
      {order.fulfilled_at && order.delivery_method === 'shipping' ? <Text style={{ color: ink.secondary }}>{order.carrier}{order.tracking_number ? <>{' · '}{order.tracking_url ? link(order.tracking_number, order.tracking_url, 'external') : order.tracking_number}</> : null}</Text>
        : (capabilities?.can_fulfill_order || canMarkReady) && !order.fulfilled_at ? <View style={{ gap: 8 }}>
          {order.delivery_method === 'shipping' ? <>{input(carrier, setCarrier, L('cms.carrier'))}{input(tracking, setTracking, L('cms.tracking_number'))}{input(trackingUrl, setTrackingUrl, L('cms.tracking_link_optional'))}</> : null}
          <Pressable accessibilityRole="button" disabled={blocked} onPress={() => void fulfil()} style={{ padding: 14, borderRadius: 8, alignItems: 'center', backgroundColor: blocked ? ink.disabled_fill : ink.text }}>
            <Text style={{ color: blocked ? ink.disabled : ink.background }}>{order.delivery_method === 'shipping' ? L('cms.mark_as_shipped') : canMarkReady ? L('order.mark_ready') : L('cms.mark_as_collected')}</Text></Pressable>
        </View> : null}
      {capabilities?.can_read_payment && order.payment && data.org_slug ? <View style={{ gap: 8 }}>
        {order.payment.receipt_url ? link(L('cms.get_receipt'), order.payment.receipt_url, 'external') : null}
        {link(L('cms.payment_and_refunds'), `/dashboard/${encodeURIComponent(data.org_slug)}/bookings/payment/${encodeURIComponent(order.payment.id)}`, 'page')}
      </View> : null}
    </View> : null}
  </View>
}
