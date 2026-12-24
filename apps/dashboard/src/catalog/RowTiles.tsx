import React from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { Picture } from '../Picture'
import { X } from '../Glyphs'
import { Check } from '../ScreenGlyphs'
import { tones, type CatalogInk } from './ink'
import { useLink } from './link'

/** A row as a card: its label, with its state's dot or what it adds at the end, over its value in large type or its off and on. */
function Tile({ row, ink, busy, press }: { row: CatalogRow; ink: CatalogInk; busy: boolean; press(row: CatalogRow): void }) {
  const link = useLink()
  const body = { color: ink.secondary, fontSize: 14, lineHeight: 20 }
  const content = <>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Text style={{ ...body, flex: 1, fontWeight: '500' as const }}>{row.label}</Text>
      {row.status ? <View aria-hidden style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.status] }} /> : null}
      {row.icon ? <Picture name={row.icon} size={20} color={ink.text} /> : null}
    </View>
    {row.value ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, marginTop: 8 }}>
      <Text style={{ color: ink.text, fontSize: 28, lineHeight: 36, fontWeight: '600' as const }}>{row.value}</Text>
      {row.struck_value ? <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, textDecorationLine: 'line-through' }}>{row.struck_value}</Text> : null}
    </View> : null}
    {row.summary ? <Text style={{ ...body, marginTop: 4, marginBottom: row.segments ? 12 : 0 }}>{row.summary}</Text> : null}
    {row.segments ? <View role="radiogroup" accessibilityLabel={row.label} style={{ flexDirection: 'row', marginTop: 'auto', borderRadius: 22, backgroundColor: ink.muted }}>
      {row.segments.map(segment => {
        const Glyph = segment.id === 'on' ? Check : X
        return <Pressable key={segment.id} role="radio" aria-checked={Boolean(segment.selected)} accessibilityLabel={segment.label} testID={`catalog-${row.id}-${segment.id}`} disabled={busy}
          onPress={() => { if (!segment.selected) press({ ...row, action: segment.action }) }}
          style={{ flex: 1, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: segment.selected ? ink.text : undefined }}>
          <Glyph size={18} color={segment.selected ? ink.background : ink.text} />
        </Pressable>
      })}
    </View> : null}
  </>
  const style = { padding: 20, borderRadius: 24, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card, ...row.segments ? { minHeight: 128 } : {} }
  return row.to ? <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.value, row.struck_value, row.summary].filter(Boolean).join(' ')} disabled={busy} {...link(row.to, () => press(row))} style={style}>{content}</Pressable>
    : <View testID={`catalog-${row.id}`} style={style}>{content}</View>
}

/** The rows as cards, one over the other, as Airbnb's selected nights. */
export function RowTiles({ doc, ink, busy, press }: { doc: CatalogScreenDocument; ink: CatalogInk; busy: boolean; press(row: CatalogRow): void }) {
  return <View style={{ gap: 8 }}>{doc.rows.map(row => <Tile key={row.id} row={row} ink={ink} busy={busy} press={press} />)}</View>
}
