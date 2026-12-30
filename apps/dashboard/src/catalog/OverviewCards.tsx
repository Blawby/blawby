import React, { useContext, useState } from 'react'
import { Image, Pressable, useWindowDimensions, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogRow } from '../../../../shared/catalog-screen'
import { Check, Ellipsis, ImageIcon, ImagePlus } from '../ScreenGlyphs'
import { MenuPopover } from '../MenuPopover'
import { Picture } from '../Picture'
import { alpha, tones, type CatalogInk } from './ink'
import { LinkOrigin, useLink } from './link'

export function StatusDot({ tone, ink, booking }: { booking?: boolean; tone: NonNullable<CatalogRow['badge']>['tone']; ink: CatalogInk }) {
  return <View testID={`status-dot-${tone}`} aria-hidden style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: booking && tone === 'success' ? ink.success_accent : tones(ink)[tone] }} />
}

/**
 * The cover, with up to two additional photos tilted behind it; one photo alone fills the card.
 */
function Fan({ photos, narrow, ink }: { photos: string[]; narrow: boolean; ink: CatalogInk }) {
  // Narrower than the fan's span, every tile shrinks by the same share so the fan stays inside the card.
  const origin = useContext(LinkOrigin)
  const [width, setWidth] = useState(0)
  const span = 2 * 1.15 * (narrow ? 144 : 176)
  const k = width ? Math.min(1, width / span) : 1
  const scaled = (w: number, h: number) => ({ width: w * k, height: h * k })
  const side = narrow ? scaled(144, 112) : scaled(176, 144)
  const middle = narrow ? scaled(160, 128) : scaled(192, 160)
  const height = (narrow ? 176 : 208) * k
  const [centre, left, right] = photos
  const tilted = (uri: string, offset: number, rotate: string) => {
    const style = { position: 'absolute' as const, left: '50%' as const, top: (height - side.height) / 2, marginLeft: offset, ...side, borderRadius: 16, opacity: 0.9,
      transform: [{ rotate }], boxShadow: [{ offsetX: 0, offsetY: 4, blurRadius: 6, spreadDistance: -1, color: alpha(ink.shadow, 0.1) }] }
    return <Image accessibilityIgnoresInvertColors source={{ uri: new URL(uri, origin).href }} resizeMode="cover" style={style} />
  }
  // One picture has nothing to fan: it leads the card at the card's width.
  if (centre && photos.length === 1) return <View aria-hidden style={{ width: '100%', aspectRatio: 3 / 2, marginTop: 12, borderRadius: 16, overflow: 'hidden', backgroundColor: ink.muted }}>
    <Image accessibilityIgnoresInvertColors source={{ uri: new URL(centre, origin).href }} resizeMode="cover" style={{ width: '100%', height: '100%' }} />
  </View>
  return <View aria-hidden onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ height, marginVertical: 12 }}>
    {left ? tilted(left, -1.15 * side.width, '-6deg') : null}
    {right ? tilted(right, 0.15 * side.width, '6deg') : null}
    <View style={{ position: 'absolute', left: '50%', top: (height - middle.height) / 2, marginLeft: -middle.width / 2, ...middle, borderRadius: 16, overflow: 'hidden',
      alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted, borderWidth: 1, borderColor: ink.border,
      boxShadow: [{ offsetX: 0, offsetY: 20, blurRadius: 25, spreadDistance: -5, color: alpha(ink.shadow, 0.1) }] }}>
      {centre ? <Image accessibilityIgnoresInvertColors source={{ uri: new URL(centre, origin).href }} resizeMode="cover" style={middle} /> : <ImageIcon size={narrow ? 40 : 48} color={ink.border} />}
    </View>
  </View>
}

/** An editor card's content, in Vue's type: its label with any status dot, then its photos, its labelled columns, its features with their pictures, its lines, its title or its summary. */
export function CardSummary({ row, ink, shown }: { row: CatalogRow; ink: CatalogInk; shown?: string }) {
  const origin = useContext(LinkOrigin)
  const previews = Boolean(row.features?.some(feature => feature.summary !== undefined))
  const narrow = useWindowDimensions().width < 640
  const body = { color: ink.secondary, fontSize: 16, lineHeight: 24 }
  return <View style={{ flex: 1 }}>
    {/* Labelled columns name themselves, so the card's own label is not drawn above them. */}
    {row.columns?.length ? null : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {row.badge?.dot_only ? <StatusDot booking tone={row.badge.tone} ink={ink} /> : row.status ? <StatusDot tone={row.status} ink={ink} /> : null}
      <Text style={{ flex: 1, color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{row.label}</Text>
    </View>}
    {/* A home with no photos yet asks for its first, in Vue's muted panel, where the fan would be. */}
    {row.photos && !row.photos.length && row.placeholder ? <View style={{ marginTop: 24, alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 32, borderRadius: 12, backgroundColor: ink.muted }}>
      <ImagePlus size={32} color={ink.secondary} />
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20 }}>{shown}</Text>
    </View>
    : row.photos ? <>{shown || row.photo_summary ? <Text style={{ ...body, marginTop: 4 }}>{[shown, row.photo_summary].filter(Boolean).join(' · ')}</Text> : null}<Fan photos={row.photos} narrow={narrow} ink={ink} /></>
      : row.columns?.length ? <View style={{ flexDirection: 'row' }}>
        {/* The second of two is set against the card's end, as Airbnb's Checkout beside its Check-in. */}
        {row.columns.map((column, index) => <View key={column.label} style={{ flex: 1, ...(index > 0 && { paddingLeft: 16 }), ...(index < row.columns!.length - 1 ? { borderRightWidth: 1, borderRightColor: ink.border, paddingRight: 16 } : row.columns!.length === 2 && { alignItems: 'flex-end' }) }}>
          <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{column.label}</Text>
          <Text style={{ ...body, marginTop: 4, textAlign: row.columns!.length === 2 && index === 1 ? 'right' : 'left' }}>{column.value}</Text>
        </View>)}
      </View>
      : row.features?.length ? <View style={{ marginTop: previews ? 16 : 12, gap: previews ? 12 : 0 }}>
        {row.features.map((feature, index) => { if (previews) {
          return <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 48, height: 48, borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
              {feature.image ? <Image accessibilityIgnoresInvertColors source={{ uri: new URL(feature.image, origin).href }} resizeMode="cover" style={{ width: 48, height: 48 }} />
                : <Picture name={feature.icon} size={20} color={ink.secondary} />}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{feature.label}</Text>
              {feature.summary ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16, marginTop: 2 }}>{feature.summary}</Text> : null}
            </View>
          </View>
        }
          return <View key={feature.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 36 }}>
            {feature.icon ? <View style={{ width: 24, height: 24 }}><Picture name={feature.icon} size={24} color={ink.text} /></View> : null}
            <Text numberOfLines={1} style={{ flex: 1, color: ink.text, fontSize: 16, lineHeight: 24 }}>{feature.label}</Text>
          </View> })}
        {row.more_label ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20, paddingTop: 12 }}>{row.more_label}</Text> : null}
      </View>
      : row.lines?.length ? <View style={{ marginTop: 4, gap: 8 }}>{row.lines.map(line => <Text key={line} numberOfLines={row.summary_lines} style={body}>{line}</Text>)}</View>
        // A summary keeps its line breaks and shows four lines, as Vue's editor card; a title-sized one keeps two.
        : shown ? <Text numberOfLines={row.summary_lines ?? (row.summary_style === 'title' ? 2 : 4)} style={row.summary_style === 'title' ? { color: ink.secondary, fontSize: 22, lineHeight: 28, marginTop: 6, fontWeight: '500' as const }
          : { ...body, marginTop: 4 }}>{shown}</Text> : null}
    {row.note ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 12 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.note.status] }} />
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{row.note.label}</Text>
    </View> : null}
  </View>
}

/** A setting's number in an outlined card, in Airbnb's large type. */
export const valueCardFigure = { fontSize: 22, lineHeight: 28, fontWeight: '700' as const, fontVariant: ['tabular-nums' as const] }

/**
 * An outlined card's words, as Airbnb's calendar settings: a small label over what it is for, then its value with what that value comes to beside it.
 * A number is large, a choice under what it is for is semibold, and any other choice is plain. A value at the end stands beside the words instead; a
 * title-sized summary is itself the number.
 */
export function ValueCardSummary({ row, ink }: { row: CatalogRow; ink: CatalogInk }) {
  const body = { color: ink.secondary, fontSize: 14, lineHeight: 20 }
  const titled = row.summary_style === 'title'
  const large = titled ? row.summary : row.value_align === 'end' ? undefined : row.value
  const type = titled || row.value_style === 'figure' ? valueCardFigure : row.summary ? { fontSize: 18, lineHeight: 24, fontWeight: '600' as const } : { fontSize: 16, lineHeight: 22 }
  return <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
    <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{row.label}</Text>
    {row.summary && row.summary_style !== 'title' ? <Text numberOfLines={row.summary_lines} style={body}>{row.summary}</Text> : null}
    {row.lines?.map(line => <Text key={line} style={body}>{line}</Text>)}
    {large || row.value_detail ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 16, marginTop: row.summary && !titled ? 8 : 0 }}>
      {large ? <Text style={{ ...type, color: ink.text }}>{large}</Text> : <View />}
      {row.value_detail ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{row.value_detail}</Text> : null}
    </View> : null}
  </View>
}

/**
 * The rows with a picture as square tiles, two to five across as the pane allows, as Vue's grids: a tile with a caption is a card with 16 px corners, a bare photo has 8.
 * A tile's pill sits on its picture, and a tile with a menu floats its ••• over the picture's corner. While rows are being picked each tile is a checkbox instead.
 */
export function TileGrid({ rows, ink, press, picking }: { rows: CatalogRow[]; ink: CatalogInk; press(row: CatalogRow): void
  picking?: { selected: readonly string[]; label: string; toggle(id: string): void } }) {
  const link = useLink()
  const origin = useContext(LinkOrigin)
  const [width, setWidth] = useState(0)
  const [menu, setMenu] = useState('')
  const columns = width >= 1480 ? 5 : width >= 760 ? 4 : width >= 520 ? 3 : 2
  const size = (width - 16 * (columns - 1)) / columns
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: picking || !rows.some(row => row.summary) ? 16 : 32, marginBottom: 24 }}>
    {width ? rows.map(row => {
      const radius = row.summary ? 16 : 8
      const chosen = picking?.selected.includes(row.id) ?? false
      // A photo of the grid editor sits inside the 2 px ring that marks it picked, as Vue's did; a titled tile, as a room of the photo tour, fills its square.
      const ring = picking || !row.summary
      const picture = <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', borderWidth: ring ? 2 : 0, borderColor: chosen ? ink.accent : 'transparent', backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center' }}>
        <Image accessibilityIgnoresInvertColors source={{ uri: new URL(row.image!, origin).href }} resizeMode={row.image_fit ?? 'cover'} style={{ width: row.image_fit === 'contain' ? '70%' : '100%', height: row.image_fit === 'contain' ? '70%' : '100%' }} />
        {row.badge ? <Text style={{ position: 'absolute', top: 12, left: 12, color: ink.text, backgroundColor: ink.card, fontSize: 12, lineHeight: 16, fontWeight: '500' as const, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, overflow: 'hidden' }}>{row.badge.label}</Text> : null}
        {picking ? <View style={{ position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: chosen ? ink.accent : ink.scrim }}>
          {chosen ? <Check size={12} color={ink.on_accent} /> : null}</View> : null}
      </View>
      if (picking) return <Pressable key={row.id} testID={`catalog-pick-${row.id}`} role="checkbox" aria-checked={chosen} accessibilityLabel={picking.label.replace('{value_1}', row.label)}
        onPress={() => picking.toggle(row.id)} style={{ width: size }}>{picture}</Pressable>
      return <View key={row.id} style={{ width: size, zIndex: menu === row.id ? 2 : 0 }}>
        <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.summary, row.badge?.label].filter(Boolean).join(' ')}
          {...(row.to ? link(row.to, () => press(row)) : { role: 'button' as const, onPress: () => press(row) })}>
          {picture}
          {row.summary ? <>
            <Text numberOfLines={1} style={{ marginTop: 12, color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{row.label}</Text>
            <Text numberOfLines={1} style={{ marginTop: 4, color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{row.summary}</Text></> : null}
        </Pressable>
        {row.menu && row.menu_label ? <View style={{ position: 'absolute', top: 12, right: 12 }}>
          <Pressable testID={`catalog-${row.id}-menu`} accessibilityRole="button" accessibilityLabel={row.menu_label} aria-expanded={menu === row.id} onPress={() => setMenu(menu === row.id ? '' : row.id)}
            style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.text, shadowColor: ink.shadow, shadowOpacity: 0.08, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } }}>
            <Ellipsis size={20} color={ink.background} /></Pressable>
          {menu === row.id ? <MenuPopover ink={ink} choices={row.menu} testID={`catalog-${row.id}-menu`} top={40}
            choose={choice => { setMenu(''); if (choice.action) press({ ...row, action: choice.action }); else if (choice.to) press({ ...row, to: choice.to, action: undefined }) }} /> : null}
        </View> : null}
      </View>
    }) : null}
  </View>
}
