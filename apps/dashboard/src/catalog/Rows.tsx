import React, { useRef, useState } from 'react'
import { Image, Platform, Pressable, Text, useWindowDimensions, View, type TextStyle } from 'react-native'
import { SectionHeading, ToggleRow } from '../FormControls'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { Check, ChevronRight, Ellipsis, ImageIcon, ImagePlus } from '../Glyphs'
import { MenuPopover } from '../MenuPopover'
import { alpha, type CatalogInk } from './ink'
import { useImage, useLink } from './link'
import { fontStyle } from '../fonts'
import { Picture } from '../Picture'
import { EmptyPanel } from './Chrome'
import { formatTimestamp } from '../../../../utils/timezone'

export const tones = (ink: CatalogInk) => ({ success: ink.rating_accent, neutral: ink.secondary, warning: ink.warning_accent, error: ink.accent })

/** One document row: its label, value and badge, and a chevron when it opens something. */
export function RowButton({ row, doc, ink, value, active, busy, editing, press, menu, unsaved, copies }: {
  row: CatalogRow; doc: CatalogScreenDocument; ink: CatalogInk; value?: string; active: boolean; busy: boolean; editing?: boolean; press(row: CatalogRow): void; menu?: boolean; unsaved?: boolean; copies?: boolean
}) {
  const link = useLink()
  const image = useImage()
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const card = doc.row_style === 'cards'
  // A heading row is the record's bold title, with the line under it that names who it belongs to.
  if (row.heading) return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 }}>
    <View style={{ flex: 1 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontSize: doc.presentation.title_size + 6, lineHeight: (doc.presentation.title_size + 6) * 1.3, ...fontStyle('Poppins', 600) }}>{row.label}</Text>
      {row.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size, ...fontStyle('Poppins', 400) }}>{row.summary}</Text> : null}
      {row.avatars?.length ? <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 16 }}>
        {row.avatars.map((person, index) => <View key={person.label + index} accessibilityLabel={person.label} style={{ width: 40, height: 40, borderRadius: 20, marginLeft: index ? -8 : 0, borderWidth: 2, borderColor: ink.background,
          alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: ink.muted }}>
          <Avatar image={person.image} label={person.label} size={36} ink={ink} />
        </View>)}
        {row.avatars_more ? <View accessibilityLabel={row.avatars_more.spoken} style={{ width: 32, height: 32, borderRadius: 16, marginLeft: -8, borderWidth: 2, borderColor: ink.background, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
          <Text style={{ color: ink.text, fontSize: 12, ...fontStyle('Poppins', 700) }}>{row.avatars_more.label}</Text></View> : null}
      </View> : null}
    </View>
    {row.badge ? <Badge badge={row.badge} ink={ink} /> : null}
  </View>
  // Labelled values side by side on a muted card, as check-in beside checkout: the last column sits against the right edge.
  if (row.columns?.length && !card) return <View accessible accessibilityLabel={row.label} style={{ flexDirection: 'row', padding: 16, marginVertical: 8, borderRadius: 12, backgroundColor: ink.muted }}>
    {row.columns.map((column, index) => { const last = index === row.columns!.length - 1 && index > 0
      return <View key={column.label} style={{ flex: 1, alignItems: last ? 'flex-end' : 'flex-start', ...(index < row.columns!.length - 1 ? { borderRightWidth: 1, borderRightColor: ink.border, paddingRight: 16, marginRight: 16 } : {}) }}>
        <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, ...fontStyle('Poppins', 600) }}>{column.label}</Text>
        <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size, lineHeight: doc.presentation.body_size * 1.5, textAlign: last ? 'right' : 'left', marginTop: 4, ...fontStyle('Poppins', 400) }}>{column.value}</Text>
      </View> })}
  </View>
  if (row.checked !== undefined) return <ToggleRow compact={doc.compact_sheet} label={row.label} value={row.checked} setValue={() => press(row)} disabled={busy} ink={ink} />
  const to = editing ? row.remove?.to : row.to
  const opens = Boolean(to && !row.action || !editing && row.external_url)
  // A row with a value to copy copies it when it opens nothing else, on a device that has a clipboard.
  const copying = Boolean(copies && !editing && row.copy_value && !row.action && !to && !row.external_url)
  const waiting = Boolean(unsaved && row.needs_saved)
  const summary = row.local_timestamp
    ? formatTimestamp(row.local_timestamp.at, row.local_timestamp.locale, Intl.DateTimeFormat().resolvedOptions().timeZone)
    : row.summary
  const endValue = !editing && row.value_align === 'end' ? row.value : undefined
  const shown = editing ? row.remove?.label : waiting ? row.needs_saved : value ?? (endValue === undefined ? row.value : undefined) ?? summary
  const pressed = () => press(editing ? { ...row, action: undefined, external_url: undefined, to } : row)
  const href = waiting ? undefined : to ?? (!editing ? row.external_url : undefined)
  const nav = href && !(row.action && !editing) ? link(href, pressed) : { role: 'button' as const, onPress: pressed }
  // A row's own ••• holds what is done to it, as removing a member or resending an invitation; the row itself still opens.
  const overflow = Boolean(row.menu?.length && row.menu_label && !menu && !editing && !card)
  const line = { borderBottomWidth: 1, borderBottomColor: ink.border }
  // A list row's state colours its words and icon, as Vue's readiness line: amber for a shortage, red when it is urgent.
  const tone = row.status && !card && row.status !== 'neutral' ? tones(ink)[row.status] : undefined
  const cut = Boolean(row.clamp && clipped && !expanded)
  const named = Boolean(!card && !editing && !menu && row.action?.label && row.action.label !== row.label && row.action.label !== shown && !row.value_detail)
  if (row.button === 'primary' && !editing) return <View style={{ gap: 8, marginVertical: 8 }}>
    <Pressable testID={`catalog-${row.id}`} accessibilityRole="button" disabled={busy || waiting} {...nav}
      style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 8, padding: 12, backgroundColor: busy || waiting ? ink.disabled_fill : ink.text }}>
      <Text style={{ color: busy || waiting ? ink.disabled : ink.background, ...fontStyle('Poppins', 600) }}>{row.label}</Text>
    </Pressable>
    {shown ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{shown}</Text> : null}
  </View>
  const body = <Pressable testID={`catalog-${row.id}`} accessibilityLabel={row.action?.kind === 'request' && row.action.label === row.label ? row.label : [row.label, shown, ...(row.lines ?? []), row.note?.label, endValue, row.value_detail, named && row.action!.label].filter(Boolean).join(' ')}
    accessibilityHint={row.action?.kind === 'request' && row.action.label === row.label ? [shown, ...(row.lines ?? [])].filter(Boolean).join(' ') || undefined : undefined} aria-disabled={busy || waiting} aria-selected={active}
    disabled={busy || waiting || !((!editing && row.action) || to || (!editing && row.external_url) || copying || row.jump)} {...nav} {...(menu ? { role: 'menuitem' as const } : {})}
    style={card
      // An editor card: a status sits flat on the muted ground, every other card is raised, and the open one is ringed.
      ? { flexDirection: 'row', alignItems: 'center', gap: 16, padding: 20, marginBottom: 16, borderRadius: 12, borderWidth: 2, borderColor: active ? ink.secondary : 'transparent',
        backgroundColor: row.status ? ink.muted : ink.card, ...(row.status ? {} : { shadowColor: ink.shadow, shadowOpacity: 0.08, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 3 }) }
      : { flexDirection: 'row', alignItems: 'center', gap: doc.presentation.gap, minHeight: doc.compact_sheet ? 48 : 56, paddingVertical: doc.compact_sheet ? 8 : 12, ...overflow ? { flex: 1 } : cut ? {} : line, paddingStart: row.selected_marker ? 10 : undefined, backgroundColor: active && row.selected_marker ? ink.muted : active ? ink.card : undefined }}>
    {active && row.selected_marker ? <View aria-hidden style={{ position: 'absolute', start: 0, top: 6, bottom: 6, width: 3, borderRadius: 2, backgroundColor: ink.accent }} /> : null}
    {doc.image_size || row.image_size || row.avatar ? row.avatar ? <Avatar image={row.image} label={row.label} size={row.image_size ?? doc.image_size ?? 40} ink={ink} mark={row.avatar_mark} more={row.avatar_more} />
      : row.image ? <Image accessibilityIgnoresInvertColors source={image(row.image)} resizeMode={row.image_fit ?? 'cover'} style={{ width: row.image_size ?? doc.image_size ?? 40, height: row.image_size ?? doc.image_size ?? 40, borderRadius: 12 }} />
        // A record without a picture keeps the picture's footprint: its icon, if any, on a muted tile, so rows with and without one line up.
        : row.icon || row.image === null ? <View style={{ width: row.image_size ?? doc.image_size ?? 40, height: row.image_size ?? doc.image_size ?? 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
          {row.icon ? <Picture name={row.icon} size={Math.round((row.image_size ?? doc.image_size ?? 40) * 7 / 12)} color={ink.text} /> : null}</View> : null
      : row.icon && !card ? <Picture name={row.icon} size={22} color={tone ?? ink.text} /> : null}
    {card ? <CardSummary row={row} ink={ink} shown={shown} /> : <View style={{ flex: 1, gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {row.swatch ? <View testID={`swatch-${row.id}`} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ink.background === doc.presentation.dark.background ? row.swatch.dark : row.swatch.light }} /> : null}
        <Text style={{ flexShrink: 1, color: row.action?.kind === 'delete_account' || row.action?.kind === 'delete_workspace' ? ink.accent : tone ?? ink.text, fontSize: doc.presentation.title_size, fontWeight: '500' }}>{row.label}</Text>
      </View>
      {row.clamp && !editing ? <Clamped text={[shown, ...row.lines ?? []].filter(Boolean).join('\n')} lines={row.clamp.lines} open={expanded} measured={setClipped}
        style={{ color: ink.secondary, fontSize: doc.presentation.body_size }} /> : <>
        {shown ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{shown}</Text> : null}
        {row.note ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <View aria-hidden style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tones(ink)[row.note.status] }} />
          <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{row.note.label}</Text>
        </View> : null}
        {row.lines?.map(line => <Text key={line} style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{line}</Text>)}</>}
      {row.share !== undefined ? <View testID={`share-${row.id}`} style={{ height: 4, marginTop: 6, borderRadius: 2, backgroundColor: ink.muted, overflow: 'hidden' }}>
        <View style={{ width: `${row.share}%`, height: 4, borderRadius: 2, backgroundColor: ink.accent }} /></View> : null}
    </View>}
    {endValue !== undefined || row.value_detail ? <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
      {endValue !== undefined ? <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, fontVariant: ['tabular-nums'], ...fontStyle('Poppins', 600) }}>{endValue}</Text> : null}
      {row.value_detail ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{row.value_detail}</Text> : null}
    </View> : null}
    {/* A row's own action names itself at its end, as Airbnb's Connect or Log out this device, when its label says something the row does not. */}
    {named ? <Text style={{ color: ink.text, fontSize: doc.presentation.body_size, textDecorationLine: 'underline', ...fontStyle('Poppins', 500) }}>{row.action!.label}</Text> : null}
    {row.badge ? <Badge badge={row.badge} ink={ink} /> : null}
    {opens && !card && <ChevronRight size={20} color={ink.secondary} />}
  </Pressable>
  // Read more sits under the clamped words, outside the row's own control, and shows the rest in place.
  if (cut) return <View style={line}>{body}
    <Pressable accessibilityRole="button" accessibilityHint={row.label} onPress={() => setExpanded(true)} style={{ alignSelf: 'flex-start', paddingBottom: 12 }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.body_size, textDecorationLine: 'underline', ...fontStyle('Poppins', 500) }}>{row.clamp!.more}</Text></Pressable></View>
  if (!overflow) return body
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, zIndex: open ? 2 : 0, ...line }}>
    {body}
    <View>
      <Pressable testID={`catalog-${row.id}-menu`} accessibilityRole="button" accessibilityLabel={row.menu_label} aria-expanded={open} disabled={busy} onPress={() => setOpen(current => !current)}
        style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
        <Ellipsis size={20} color={ink.text} /></Pressable>
      {open ? <MenuPopover ink={ink} choices={row.menu!} testID={`catalog-${row.id}-menu`} top={40}
        choose={choice => { setOpen(false); if (choice.action) press({ ...row, action: choice.action }); else if (choice.to) press({ ...row, to: choice.to, action: undefined }) }} /> : null}
    </View>
  </View>
}

/** A status as Vue's soft badge: its tone's words on a pill tinted with the same tone. */
export function Badge({ badge, ink }: { badge: NonNullable<CatalogRow['badge']>; ink: CatalogInk }) {
  const tone = tones(ink)[badge.tone]
  return <View style={{ alignSelf: 'center', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(tone, 0.1) }}>
    <Text style={{ color: tone, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 500) }}>{badge.label}</Text></View>
}

/** A person's round picture over their name's first letter, as Vue's `UAvatar`: the letter shows while the picture loads, and in its place if it cannot. */
export function Avatar({ image, label, size, ink, mark, more }: { image?: string | null; label: string; size: number; ink: CatalogInk; mark?: CatalogRow['avatar_mark']; more?: CatalogRow['avatar_more'] }) {
  const [failed, setFailed] = useState<string>()
  // The channel's mark sits over the circle's corner and the rest of the party overlaps its side, as Vue's reservation.
  if (mark || more) return <View style={{ flexDirection: 'row', alignItems: 'center' }}>
    <View><Avatar image={image} label={label} size={size} ink={ink} />
      {mark ? <Image accessibilityLabel={mark.label} source={{ uri: mark.url }} style={{ position: 'absolute', right: -4, bottom: -4, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: ink.background }} /> : null}</View>
    {more ? <View accessibilityLabel={more.label} style={{ marginLeft: -8, width: 32, height: 32, borderRadius: 16, borderWidth: 2, borderColor: ink.background, backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontSize: 12, ...fontStyle('Poppins', 700) }}>{more.text}</Text></View> : null}
  </View>
  return <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
    <Text style={{ color: ink.text, ...fontStyle('Poppins', 600) }}>{label.slice(0, 1).toUpperCase()}</Text>
    {image && failed !== image ? <Image accessibilityIgnoresInvertColors source={{ uri: image }} onError={() => setFailed(image)} resizeMode="cover"
      style={{ position: 'absolute', top: 0, left: 0, width: size, height: size }} /> : null}
  </View>
}

/**
 * Up to three photos fanned as Vue's pages card: the first and last tilted either side of the middle one, which carries the count. A missing photo is an empty tile,
 * and with none the middle tile shows a picture mark.
 */
function Fan({ photos, badge, narrow, ink }: { photos: string[]; badge?: string; narrow: boolean; ink: CatalogInk }) {
  // Narrower than the fan's span, every tile shrinks by the same share so the fan stays inside the card.
  const [width, setWidth] = useState(0)
  const span = 2 * 1.15 * (narrow ? 144 : 176)
  const k = width ? Math.min(1, width / span) : 1
  const scaled = (w: number, h: number) => ({ width: w * k, height: h * k })
  const side = narrow ? scaled(144, 112) : scaled(176, 144)
  const middle = narrow ? scaled(160, 128) : scaled(192, 160)
  const height = (narrow ? 176 : 208) * k
  const [left, centre, right] = photos.length >= 3 ? photos : [undefined, photos[0], photos[1]]
  const tilted = (uri: string | undefined, offset: number, rotate: string) => {
    const style = { position: 'absolute' as const, left: '50%' as const, top: (height - side.height) / 2, marginLeft: offset, ...side, borderRadius: 16, opacity: 0.9,
      transform: [{ rotate }], boxShadow: [{ offsetX: 0, offsetY: 4, blurRadius: 6, spreadDistance: -1, color: alpha(ink.shadow, 0.1) }] }
    return uri ? <Image accessibilityIgnoresInvertColors source={{ uri }} resizeMode="cover" style={style} />
      : <View style={{ ...style, backgroundColor: ink.muted, borderWidth: 1, borderColor: ink.border }} />
  }
  return <View aria-hidden onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ height, marginVertical: 12 }}>
    {tilted(left, -1.15 * side.width, '-6deg')}
    {tilted(right, 0.15 * side.width, '6deg')}
    <View style={{ position: 'absolute', left: '50%', top: (height - middle.height) / 2, marginLeft: -middle.width / 2, ...middle, borderRadius: 16, overflow: 'hidden',
      alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted, borderWidth: 1, borderColor: ink.border,
      boxShadow: [{ offsetX: 0, offsetY: 20, blurRadius: 25, spreadDistance: -5, color: alpha(ink.shadow, 0.1) }] }}>
      {centre ? <Image accessibilityIgnoresInvertColors source={{ uri: centre }} resizeMode="cover" style={middle} /> : <ImageIcon size={narrow ? 40 : 48} color={ink.border} />}
      {badge ? <Text style={{ position: 'absolute', top: 10, left: 10, color: ink.text, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 600), backgroundColor: ink.card,
        borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' }}>{badge}</Text> : null}
    </View>
  </View>
}

/** Words shown to `lines` lines; an unclamped copy laid out unseen at the same width says whether any were cut. */
function Clamped({ text, lines, open, measured, style }: { text: string; lines: number; open: boolean; measured(clipped: boolean): void; style: TextStyle }) {
  const heights = useRef({ shown: 0, full: 0 })
  const settle = (key: 'shown' | 'full', height: number) => { heights.current[key] = height; if (heights.current.shown && heights.current.full) measured(heights.current.full > heights.current.shown + 1) }
  return <View>
    <Text numberOfLines={open ? undefined : lines} onLayout={event => settle('shown', event.nativeEvent.layout.height)} style={style}>{text}</Text>
    {/* The measuring copy is laid out and never shown: hidden on the web, so the page's text, search and copy read the words once. */}
    {open ? null : <Text aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" onLayout={event => settle('full', event.nativeEvent.layout.height)}
      style={[style, { position: 'absolute', left: 0, right: 0, top: 0 }, Platform.OS === 'web' ? { visibility: 'hidden' } as TextStyle : { opacity: 0 }]}>{text}</Text>}
  </View>
}

/** An editor card's content, in Vue's type: its label with any status dot, then its photos, its labelled columns, its features with their pictures, its lines, its title or its summary. */
function CardSummary({ row, ink, shown }: { row: CatalogRow; ink: CatalogInk; shown?: string }) {
  const previews = Boolean(row.features?.some(feature => feature.summary !== undefined))
  const narrow = useWindowDimensions().width < 640
  const body = { color: ink.secondary, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 400) }
  return <View style={{ flex: 1 }}>
    {/* Labelled columns name themselves, so the card's own label is not drawn above them. */}
    {row.columns?.length ? null : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {row.status ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.status] }} /> : null}
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 600) }}>{row.label}</Text>
    </View>}
    {/* A home with no photos yet asks for its first, in Vue's muted panel, where the fan would be. */}
    {row.photos && !row.photos.length && row.placeholder ? <View style={{ marginTop: 24, alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 32, borderRadius: 12, backgroundColor: ink.muted }}>
      <ImagePlus size={32} color={ink.secondary} />
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20 }}>{shown}</Text>
    </View>
    : row.photos ? <><Fan photos={row.photos} badge={shown} narrow={narrow} ink={ink} />
      {row.note ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.note.status] }} />
        <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 500) }}>{row.note.label}</Text>
      </View> : null}</>
      : row.columns?.length ? <View style={{ flexDirection: 'row' }}>
        {row.columns.map((column, index) => <View key={column.label} style={{ flex: 1, ...(index < row.columns!.length - 1 ? { borderRightWidth: 1, borderRightColor: ink.border, paddingRight: 16, marginRight: 16 } : {}) }}>
          <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{column.label}</Text>
          <Text style={{ ...body, marginTop: 4 }}>{column.value}</Text>
        </View>)}
      </View>
      : row.features?.length ? <View style={{ marginTop: previews ? 16 : 4, gap: previews ? 12 : 0 }}>
        {row.features.map((feature, index) => { if (previews) {
          return <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 48, height: 48, borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
              {feature.image ? <Image accessibilityIgnoresInvertColors source={{ uri: feature.image }} resizeMode="cover" style={{ width: 48, height: 48 }} />
                : <Picture name={feature.icon} size={20} color={ink.secondary} />}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 500) }}>{feature.label}</Text>
              {feature.summary ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16, marginTop: 2, ...fontStyle('Poppins', 400) }}>{feature.summary}</Text> : null}
            </View>
          </View>
        }
          return <View key={feature.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 32 }}>
            {feature.icon ? <View style={{ width: 24, height: 24 }}><Picture name={feature.icon} size={24} color={ink.text} /></View> : null}
            <Text numberOfLines={1} style={{ flex: 1, color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 400) }}>{feature.label}</Text>
          </View> })}
        {row.more_label ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20, paddingTop: 12, ...fontStyle('Poppins', 400) }}>{row.more_label}</Text> : null}
      </View>
      : row.lines?.length ? <View style={{ marginTop: 4, gap: 8 }}>{row.lines.map(line => <Text key={line} numberOfLines={1} style={body}>{line}</Text>)}</View>
        // A summary keeps its line breaks and shows four lines, as Vue's editor card; a title-sized one keeps two.
        : shown ? <Text numberOfLines={row.summary_style === 'title' ? 2 : 4} style={row.summary_style === 'title' ? { color: ink.text, fontSize: 20, lineHeight: 27.5, marginTop: 4, ...fontStyle('Poppins', 500) }
          : { ...body, marginTop: 4 }}>{shown}</Text> : null}
  </View>
}

/**
 * The rows with a picture as square tiles, two to five across as the pane allows, as Vue's grids: a tile with a caption is a card with 16 px corners, a bare photo has 8.
 * A tile's pill sits on its picture, and a tile with a menu floats its ••• over the picture's corner. While rows are being picked each tile is a checkbox instead.
 */
export function TileGrid({ rows, ink, press, picking }: { rows: CatalogRow[]; ink: CatalogInk; press(row: CatalogRow): void
  picking?: { selected: readonly string[]; label: string; toggle(id: string): void } }) {
  const link = useLink()
  const image = useImage()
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
      const picture = <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', borderWidth: ring ? 2 : 0, borderColor: chosen ? ink.accent : 'transparent' }}>
        <Image accessibilityIgnoresInvertColors source={image(row.image!)} resizeMode={row.image_fit ?? 'cover'} style={{ width: '100%', height: '100%', backgroundColor: ink.muted }} />
        {row.badge ? <Text style={{ position: 'absolute', top: 12, left: 12, color: ink.text, backgroundColor: ink.card, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 500), borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, overflow: 'hidden' }}>{row.badge.label}</Text> : null}
        {picking ? <View style={{ position: 'absolute', top: 6, left: 6, width: 20, height: 20, borderRadius: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: chosen ? ink.accent : ink.scrim }}>
          {chosen ? <Check size={12} color={ink.on_accent} /> : null}</View> : null}
      </View>
      if (picking) return <Pressable key={row.id} testID={`catalog-pick-${row.id}`} role="checkbox" aria-checked={chosen} accessibilityLabel={picking.label.replace('{value_1}', row.label)}
        onPress={() => picking.toggle(row.id)} style={{ width: size }}>{picture}</Pressable>
      return <View key={row.id} style={{ width: size, zIndex: menu === row.id ? 2 : 0 }}>
        <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.summary, row.badge?.label].filter(Boolean).join(' ')}
          {...(row.to ? link(row.to, () => press(row)) : { role: 'button' as const, onPress: () => press(row) })}>
          {picture}
          {row.summary ? <>
            <Text numberOfLines={1} style={{ marginTop: 12, color: ink.text, fontSize: 16, lineHeight: 24, ...fontStyle('Poppins', 500) }}>{row.label}</Text>
            <Text numberOfLines={1} style={{ marginTop: 4, color: ink.secondary, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 400) }}>{row.summary}</Text></> : null}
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

/** The rows of a document in its groups, in order; a group with no rows is not shown. */
export function RowGroups({ doc, ink, valueFor, route, busy, editing, visible, press, unsaved, copies, anchor, go }: {
  doc: CatalogScreenDocument; ink: CatalogInk; go(to: string): void; valueFor(row: CatalogRow): string | undefined; route?: string; busy: boolean; unsaved?: boolean; editing?: boolean; visible(row: CatalogRow): boolean; press(row: CatalogRow): void; copies?: boolean
  /** Each shown group's view by its id, for a row that jumps to it. */
  anchor?(id: string, view: React.ComponentRef<typeof View> | null): void
}) {
  const groups: { id?: string; label?: string; empty_label?: string; empty_illustration?: string; to?: string }[] = doc.groups?.filter(group => !group.list) ?? [{}]
  const link = useLink()
  const heading = (group: (typeof groups)[number]) => !group.label ? null : group.to
    ? <Pressable {...link(group.to, () => go(group.to!))} style={{ alignSelf: 'flex-start' }}><SectionHeading label={group.label} ink={ink} style={{ paddingTop: 8, paddingBottom: 4 }} /></Pressable>
    : <SectionHeading label={group.label} ink={ink} style={{ paddingTop: 8, paddingBottom: 4 }} />
  const here = (route ?? '').split('?')[0]!
  const asked = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  // How many of the route's filters a row of this screen asks for, or -1 when it asks for one the route doesn't: a page's cursor is not a filter and is not compared.
  const matched = (to: string) => { const [path, query] = to.split('?') as [string, string | undefined]
    const wanted = new URLSearchParams(query)
    return here === path && [...wanted.keys()].every(key => wanted.get(key) === asked.get(key)) ? [...wanted.keys()].length : -1 }
  // A row that opens a filter of this screen, as a month or a location, is the chosen one when the route asks for what it does and no row of its group asks for more of it,
  // so "All" steps aside for "Paid", and the next page keeps both.
  const opened = (row: CatalogRow) => { const [path, query] = row.to!.split('?') as [string, string | undefined]
    if (here !== path) return query === undefined && here.startsWith(path + '/')
    const mine = matched(row.to!)
    return mine >= 0 && !doc.rows.some(other => other !== row && other.group === row.group && other.to && matched(other.to) > mine) }
  // Details the owner has not added yet wait under one heading until they do.
  const [adding, setAdding] = useState(false)
  const optional = doc.add_detail_label ? doc.rows.filter(row => row.optional_detail && visible(row)) : []
  const button = (row: CatalogRow, menu = false) => <RowButton key={row.id} row={row} doc={doc} ink={ink} value={menu ? '' : valueFor(row)} busy={busy} unsaved={unsaved} editing={editing} copies={copies} press={row_ => { setAdding(false); press(row_) }}
    active={Boolean(row.to && opened(row))} menu={menu} />
  return <>{groups.map(group => {
    const rows = doc.rows.filter(row => visible(row) && (!doc.groups || row.group === group.id) && !(doc.add_detail_label && row.optional_detail))
    if (!rows.length && group.empty_label) return <View key={group.id}>
      {heading(group)}
      {group.empty_illustration ? <EmptyPanel title={group.empty_label} illustration={group.empty_illustration} ink={ink} />
        : <Text style={{ color: ink.secondary, paddingVertical: 8 }}>{group.empty_label}</Text>}</View>
    const tiles = doc.row_style === 'grid' ? rows.filter(row => row.image) : []
    return rows.length ? <View key={group.id ?? 'screen'} ref={group.id && anchor ? view => anchor(group.id!, view) : undefined}>
      {heading(group)}
      {tiles.length ? <TileGrid rows={tiles} ink={ink} press={row => { setAdding(false); press(row) }} /> : null}
      {rows.filter(row => !tiles.includes(row)).map(row => button(row))}
    </View> : null
  })}{optional.length ? <View key="add-detail">
    <Pressable accessibilityRole="button" aria-expanded={adding} onPress={() => setAdding(open => !open)} style={{ minHeight: 56, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600' }}>{doc.add_detail_label}</Text></Pressable>
    {adding ? <View accessibilityRole="menu">{optional.map(row => button(row, true))}</View> : null}
  </View> : null}</>
}
