import React, { useState } from 'react'
import { Image, Pressable, Switch, Text, View } from 'react-native'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { icons } from '../icons'
import { ChevronRight } from '../Glyphs'
import type { CatalogInk } from './ink'
import { useLink } from './link'

const tones = (ink: CatalogInk) => ({ success: ink.rating_accent, neutral: ink.secondary, warning: ink.comparison_accent, error: ink.accent })

/** One document row: its label, value and badge, and a chevron when it opens something. */
export function RowButton({ row, doc, ink, value, active, busy, editing, press, menu, unsaved, copies }: {
  row: CatalogRow; doc: CatalogScreenDocument; ink: CatalogInk; value?: string; active: boolean; busy: boolean; editing?: boolean; press(row: CatalogRow): void; menu?: boolean; unsaved?: boolean; copies?: boolean
}) {
  const link = useLink()
  if (row.heading) return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 }}>
    <Text accessibilityRole="header" aria-level={2} style={{ flex: 1, color: ink.text, fontSize: doc.presentation.title_size + 4, fontWeight: '600' }}>{row.label}</Text>
    {row.badge ? <Text style={{ color: tones(ink)[row.badge.tone], fontSize: doc.presentation.body_size }}>{row.badge.label}</Text> : null}
  </View>
  if (row.checked !== undefined) return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: doc.presentation.gap, minHeight: 56, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: ink.border }}>
    <Text style={{ flex: 1, color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '500' }}>{row.label}</Text>
    <Switch accessibilityLabel={row.label} disabled={busy} value={row.checked} onValueChange={() => press(row)} />
  </View>
  const Icon = row.icon ? icons[row.icon as keyof typeof icons] : undefined
  const to = editing ? row.remove?.to : row.to
  const opens = Boolean(to && !row.action || !editing && row.external_url)
  // A row with a value to copy copies it when it opens nothing else, on a device that has a clipboard.
  const copying = Boolean(copies && !editing && row.copy_value && !row.action && !to && !row.external_url)
  const waiting = Boolean(unsaved && row.needs_saved)
  const shown = editing ? row.remove?.label : waiting ? row.needs_saved : value ?? row.value ?? row.summary
  const pressed = () => press(editing ? { ...row, action: undefined, external_url: undefined, to } : row)
  const href = to ?? (!editing ? row.external_url : undefined)
  const nav = href && !(row.action && !editing) ? link(href, pressed) : { role: 'button' as const, onPress: pressed }
  return <Pressable testID={`catalog-${row.id}`} accessibilityLabel={row.action?.kind === 'request' && row.action.label === row.label ? row.label : [row.label, shown, ...(row.lines ?? [])].filter(Boolean).join(' ')}
    accessibilityHint={row.action?.kind === 'request' && row.action.label === row.label ? [shown, ...(row.lines ?? [])].filter(Boolean).join(' ') || undefined : undefined} aria-disabled={busy || waiting} aria-selected={active}
    disabled={busy || waiting || !((!editing && row.action) || to || (!editing && row.external_url) || copying)} {...nav} {...(menu ? { role: 'menuitem' as const } : {})}
    style={{ flexDirection: 'row', alignItems: 'center', gap: doc.presentation.gap, minHeight: 56, paddingVertical: 12,
      ...(doc.row_style === 'cards' ? { padding: 12, marginBottom: doc.presentation.gap, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card }
        : { borderBottomWidth: 1, borderBottomColor: ink.border, backgroundColor: active ? ink.card : undefined }) }}>
    {doc.image_size || row.avatar ? row.image ? <Image accessibilityIgnoresInvertColors source={{ uri: row.image }} resizeMode={row.image_fit ?? 'cover'}
      style={{ width: doc.image_size ?? 40, height: doc.image_size ?? 40, borderRadius: row.avatar ? (doc.image_size ?? 40) / 2 : 12 }} />
      : Icon ? <View style={{ width: doc.image_size ?? 40, height: doc.image_size ?? 40, alignItems: 'center', justifyContent: 'center' }}><Icon size={22} color={ink.text} /></View>
        : row.avatar ? <View style={{ width: doc.image_size ?? 40, height: doc.image_size ?? 40, borderRadius: (doc.image_size ?? 40) / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.border }}>
          <Text style={{ color: ink.text, fontWeight: '600' }}>{row.label.slice(0, 1).toUpperCase()}</Text></View> : null
      : Icon ? <Icon size={22} color={ink.text} /> : null}
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: row.action?.kind === 'delete_account' || row.action?.kind === 'delete_workspace' ? ink.accent : ink.text, fontSize: doc.presentation.title_size, fontWeight: '500' }}>{row.label}</Text>
      {shown ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{shown}</Text> : null}
      {row.lines?.map(line => <Text key={line} style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{line}</Text>)}
    </View>
    {row.value_detail ? <Text style={{ color: ink.secondary }}>{row.value_detail}</Text> : null}
    {row.badge ? <Text style={{ color: tones(ink)[row.badge.tone], fontSize: doc.presentation.body_size }}>{row.badge.label}</Text> : null}
    {opens && <ChevronRight size={20} color={ink.secondary} />}
  </Pressable>
}

/** The rows of a document in its groups, in order; a group with no rows is not shown. */
export function RowGroups({ doc, ink, valueFor, route, busy, editing, visible, press, unsaved, copies }: {
  doc: CatalogScreenDocument; ink: CatalogInk; valueFor(row: CatalogRow): string | undefined; route?: string; busy: boolean; unsaved?: boolean; editing?: boolean; visible(row: CatalogRow): boolean; press(row: CatalogRow): void; copies?: boolean
}) {
  const groups = doc.groups?.filter(group => !group.list) ?? [{ id: undefined, label: undefined, empty_label: undefined }]
  const here = (route ?? '').split('?')[0]!
  // Details the owner has not added yet wait under one heading until they do.
  const [adding, setAdding] = useState(false)
  const optional = doc.add_detail_label ? doc.rows.filter(row => row.optional_detail && visible(row)) : []
  const button = (row: CatalogRow, menu = false) => <RowButton key={row.id} row={row} doc={doc} ink={ink} value={menu ? '' : valueFor(row)} busy={busy} unsaved={unsaved} editing={editing} copies={copies} press={row_ => { setAdding(false); press(row_) }}
    active={Boolean(row.to && (here === row.to || here.startsWith(row.to + '/')))} menu={menu} />
  return <>{groups.map(group => {
    const rows = doc.rows.filter(row => visible(row) && (!doc.groups || row.group === group.id) && !(doc.add_detail_label && row.optional_detail))
    if (!rows.length && group.empty_label) return <View key={group.id}>
      <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600', paddingVertical: 8 }}>{group.label}</Text>
      <Text style={{ color: ink.secondary, paddingVertical: 8 }}>{group.empty_label}</Text></View>
    return rows.length ? <View key={group.id ?? 'screen'}>
      {group.label ? <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600', paddingVertical: 8 }}>{group.label}</Text> : null}
      {rows.map(row => button(row))}
    </View> : null
  })}{optional.length ? <View key="add-detail">
    <Pressable accessibilityRole="button" aria-expanded={adding} onPress={() => setAdding(open => !open)} style={{ minHeight: 56, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600' }}>{doc.add_detail_label}</Text></Pressable>
    {adding ? <View accessibilityRole="menu">{optional.map(row => button(row, true))}</View> : null}
  </View> : null}</>
}
