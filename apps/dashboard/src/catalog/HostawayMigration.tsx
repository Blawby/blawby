import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { Picker } from '@react-native-picker/picker'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { isMigrationPreview, isMigrationVerification, type MigrationListing, type MigrationPreview, type MigrationRules, type MigrationVerification } from '../../../../shared/stay-migration'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

const NOT_MOVING = '__not_moving__'

/** The move from Hostaway: sign in with the account's API secret, review each listing's home and what it brings, move it, then read Airbnb back. */
export function HostawayMigration({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const control = doc.hostaway_migration
  const [account, setAccount] = useState('')
  const [secret, setSecret] = useState('')
  const [homes, setHomes] = useState<Record<string, string>>({})
  const [gaps, setGaps] = useState<Record<string, string>>({})
  const [kept, setKept] = useState<Record<string, boolean>>({})
  const [preview, setPreview] = useState<MigrationPreview | null>(null)
  const [verification, setVerification] = useState<MigrationVerification | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const active = useRef(true)
  useEffect(() => () => { active.current = false }, [])
  if (!control) return null
  const text = (key: string, a?: string | number, b?: string | number, c?: string | number) =>
    (control.messages[`cms.${key}`] ?? '').replaceAll('§1§', String(a ?? '')).replaceAll('§2§', String(b ?? '')).replaceAll('§3§', String(c ?? ''))
  const body = (choices = homes, keep = kept) => ({ account_id: account, client_secret: secret, homes: choices,
    gap_nights: Object.fromEntries(Object.entries(gaps).map(([id, value]) => [id, value.trim() ? Number(value) : null])), keep_rules: keep })
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setFailure('')
    try { await work() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const answer = (result: unknown) => {
    if (!isMigrationPreview(result)) throw new Error(text('the_migration_could_not_be_completed'))
    if (active.current) { setPreview(result); setHomes(Object.fromEntries(result.listings.map(listing => [listing.listing_id, listing.product_id ?? '']))) }
    return result
  }
  const read = (choices = homes, keep = kept) => run(async () => { setVerification(null); answer(await host.request(`${control.api_path}/preview`, 'POST', body(choices, keep))) })
  const move = () => run(async () => {
    setVerification(null)
    let left = Infinity
    while (active.current) {
      const result = answer(await host.request(`${control.api_path}/import`, 'POST', body()))
      if (!result.remaining) break
      if (result.remaining >= left) throw new Error(text('the_migration_could_not_be_completed'))
      left = result.remaining
    }
    await saved()
  })
  const check = () => run(async () => {
    const ids = [...new Set(Object.values(homes).filter(Boolean))]
    setVerification(null)
    const checked: MigrationVerification['homes'] = []
    for (let offset = 0; offset < ids.length && active.current; offset += 5) {
      const result = await host.request(`${control.api_path}/verify`, 'POST', { ...body(), product_ids: ids.slice(offset, offset + 5) })
      if (!isMigrationVerification(result)) throw new Error(text('the_migration_could_not_be_completed'))
      checked.push(...result.homes)
    }
    if (active.current) setVerification({ homes: checked })
  })

  const button = (label: string, onPress: () => void, primary = false, off = false) => <Pressable accessibilityRole="button" disabled={busy || off} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', opacity: busy || off ? 0.5 : 1, backgroundColor: primary ? ink.text : ink.card }}><Text style={{ color: primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const field = (label: string, value: string, onChange: (value: string) => void, hidden = false) => <View style={{ gap: 4 }}><Text style={{ color: ink.text }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} autoCapitalize="none" autoCorrect={false} secureTextEntry={hidden} editable={!busy}
      style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} /></View>
  const heading = (value: string) => <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{value}</Text>
  const secondary = (value: string, key?: string) => <Text key={key} style={{ color: ink.secondary }}>{value}</Text>
  const rules = (value: MigrationRules) => [text('minimum_stay_value_1_nights', value.min_nights), value.gap_nights ? text('gap_nights_up_to_value_1', value.gap_nights) : text('gap_nights_off'),
    text('discounts_value_1_weekly_value_2_monthly', value.weekly_percent ?? 0, value.monthly_percent ?? 0),
    ...value.booking_lead_time === null ? [] : [`${text('advance_notice')} ${value.booking_lead_time}h`]].join(' · ')
  const listing = (row: MigrationListing) => {
    const ready = row.stays.filter(stay => stay.state === 'ready').length
    const here = row.stays.filter(stay => stay.state === 'existing').length
    return <View key={row.listing_id} style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: ink.card }}>
      {heading(row.name)}
      <Picker accessibilityLabel={text('blawby_home_for_value_1', row.name)} selectedValue={homes[row.listing_id] || NOT_MOVING} style={{ color: ink.text }} enabled={!busy}
        onValueChange={value => void read({ ...homes, [row.listing_id]: value === NOT_MOVING ? '' : String(value) })}>
        <Picker.Item label={text('not_moving')} value={NOT_MOVING} />
        {(preview?.homes ?? []).map(home => <Picker.Item key={home.product_id} label={home.name} value={home.product_id} />)}
      </Picker>
      {row.matched_by_airbnb ? secondary(text('matched_by_its_airbnb_listing')) : null}
      {row.product_id ? <View style={{ gap: 4 }}><Text style={{ color: ink.text }}>{text('gap_nights_in_hostaway_empty_if_off')}</Text>
        <TextInput accessibilityLabel={text('gap_nights_in_hostaway_empty_if_off')} keyboardType="number-pad" editable={!busy} value={gaps[row.listing_id] ?? (row.rules.gap_nights ? String(row.rules.gap_nights) : '')}
          onChangeText={value => setGaps({ ...gaps, [row.listing_id]: value.replace(/[^0-9]/g, '') })} onEndEditing={() => void read()} onBlur={() => void read()}
          style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12, maxWidth: 120 }} />
        {secondary(text('hostaway_does_not_share_gap_nights_copy_the_number_from_this_listing'))}</View> : null}
      {secondary(`${text('from_hostaway')}: ${rules(row.rules)}`)}
      {row.current ? secondary(`${text('now_in_blawby')}: ${rules(row.current)}`) : null}
      {row.current ? <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: Boolean(kept[row.listing_id]) }} disabled={busy}
        onPress={() => { const next = { ...kept, [row.listing_id]: !kept[row.listing_id] }; setKept(next); void read(homes, next) }} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: ink.border, backgroundColor: kept[row.listing_id] ? ink.text : undefined }} />
        <Text style={{ flex: 1, color: ink.text }}>{text('keep_this_home_s_minimum_stay_gap_nights_and_discounts')}</Text></Pressable> : null}
      {row.product_id ? secondary(text('value_1_dated_minimums_and_value_2_blocked_date_ranges_to_add', row.minimums.length, row.blocks.length)) : null}
      {row.product_id ? secondary(text('value_1_stays_to_add_value_2_already_here', ready, here)) : null}
      {row.stays.filter(stay => stay.state === 'needs_attention').map(stay => <Text key={stay.source_id} style={{ color: ink.accent }}>
        • {stay.guest_name || stay.source_id} · {stay.check_in_date} → {stay.check_out_date}: {stay.issue}</Text>)}
    </View>
  }

  const unresolved = (preview?.listings ?? []).some(row => row.product_id && row.stays.some(stay => stay.state === 'needs_attention'))
  return <View style={{ gap: 16 }}>
    {!preview ? <View style={{ gap: 12 }}>
      {secondary(text('in_hostaway_open_settings_hostaway_api_and_create_an_api_secret'))}
      {button(text('open_hostaway_api_settings'), () => void host.openRoute({ to: control.instructions_url, presentation: 'external' }))}
      {field(text('hostaway_account_id'), account, setAccount)}
      {field(text('hostaway_api_secret'), secret, setSecret, true)}
      {button(text('read_hostaway'), () => void read(), true, !account.trim() || !secret.trim())}
    </View> : <View style={{ gap: 12 }}>
      {!preview.homes.length ? <View style={{ gap: 8 }}>{heading(text('add_your_airbnb_homes_first'))}{button(text('open_airbnb_sync'), () => void host.openRoute({ to: control.airbnb_to, presentation: 'page' }))}</View> : null}
      {preview.listings.map(listing)}
      {preview.remaining ? button(text('move_value_1_changes', preview.remaining), () => void move(), true)
        : <View style={{ gap: 8 }}>{unresolved || !Object.values(homes).some(Boolean) ? null : heading(text('the_listings_you_chose_are_in_blawby'))}{button(text('check_airbnb_calendars'), () => void check(), true, !Object.values(homes).some(Boolean))}</View>}
      {verification ? <View style={{ gap: 8 }}>
        {heading(verification.homes.every(home => home.state === 'verified') ? text('occupied_dates_are_protected') : text('the_handover_needs_attention'))}
        {verification.homes.map(home => <View key={home.product_id} style={{ gap: 4, padding: 12, borderRadius: 12, backgroundColor: ink.card }}>
          <Text style={{ color: ink.text, fontWeight: '500' }}>{home.name}</Text>
          {home.detail ? secondary(home.detail) : null}
          {home.unverified_dates.length ? secondary(`${text('dates_still_needing_verification')}: ${home.unverified_dates.join(', ')}`) : null}
          {home.mismatches.map(mismatch => <Text key={mismatch} style={{ color: ink.accent }}>• {mismatch}</Text>)}</View>)}
      </View> : null}
    </View>}
    {busy ? <ActivityIndicator /> : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
