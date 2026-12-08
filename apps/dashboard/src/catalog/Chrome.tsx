import React from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { icons } from '../icons'
import { useLink } from './link'
import type { CatalogInk } from './ink'

type Go = (to: string, replace?: boolean) => void

/** The round previous, today and next steps above a calendar, and the linked tabs that choose its view. */
export function Toolbar({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const link = useLink()
  if (!doc.toolbar?.length) return null
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: doc.presentation.gap }}>
    {doc.toolbar.map(item => {
      const Icon = item.replace && item.icon ? icons[item.icon as keyof typeof icons] : undefined
      return <Pressable key={item.id} testID={`catalog-${item.id}`} accessibilityLabel={item.label} disabled={!item.to}
        {...(item.to ? link(item.to, () => go(item.to!, item.replace)) : { role: 'button' as const })}
        style={{ minHeight: 40, minWidth: 40, paddingHorizontal: Icon ? 0 : 16, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
        {Icon ? <Icon size={20} color={ink.text} /> : <Text style={{ color: ink.text }}>{item.label}</Text>}</Pressable>
    })}
  </View>
}

export function Filters({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const linked = doc.filters?.filter(filter => filter.to) ?? []
  if (!doc.filter_label || !linked.length) return null
  // Segmented: the choices share one muted track and the chosen one is raised in it.
  const segmented = doc.filter_style === 'segmented'
  return <View accessibilityRole="tablist" accessibilityLabel={doc.filter_label} style={segmented
    ? { flexDirection: 'row', padding: 4, borderRadius: 999, backgroundColor: ink.muted, marginBottom: 24 } : { flexDirection: 'row', flexWrap: 'wrap', gap: doc.presentation.gap }}>
    {linked.map(filter => {
      const active = doc.active_filter === filter.value
      return <Pressable key={filter.value} accessibilityRole="tab" aria-selected={active} onPress={() => go(filter.to!)}
        style={segmented ? { flex: 1, height: 40, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
          ...(active ? { backgroundColor: ink.card, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 } : {}) }
          : { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: active ? ink.text : ink.card }}>
        <Text style={segmented ? { color: active ? ink.text : ink.secondary, fontSize: 14, fontWeight: '600' } : { color: active ? ink.background : ink.text }}>{filter.label}</Text></Pressable>
    })}
  </View>
}

export function EmptyState({ doc, ink }: { doc: CatalogScreenDocument; ink: CatalogInk }) {
  const empty = doc.empty_title && !doc.fields.length && !doc.issues?.length && !doc.date_grid
    && !doc.intro && !doc.cards?.length && !doc.rows.some(row => !doc.empty_group || row.group === doc.empty_group)
  if (!empty) return null
  return <View style={{ alignItems: 'center', gap: doc.presentation.gap, padding: 24 }}>
    {doc.empty_illustration ? <Image accessibilityIgnoresInvertColors source={{ uri: doc.empty_illustration }} resizeMode="contain"
      style={{ width: doc.empty_image_size ?? 112, height: doc.empty_image_size ?? 112 }} /> : null}
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600' }}>{doc.empty_title}</Text>
  </View>
}
