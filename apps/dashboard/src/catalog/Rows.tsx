import React, { useRef, useState } from 'react'
import { Image, Platform, Pressable, View, type TextStyle } from 'react-native'
import { Text } from '../Typography'
import { DocumentSheet } from '../DocumentSheet'
import { SectionHeading, ToggleRow } from '../FormControls'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { ChevronRight } from '../Glyphs'
import { Ellipsis } from '../ScreenGlyphs'
import { MenuPopover } from '../MenuPopover'
import { tones, useInkScheme, type CatalogInk } from './ink'
import { useImage, useLink } from './link'
import { Picture } from '../Picture'
import { EmptyPanel } from './Chrome'
import { CardSummary, StatusDot, TileGrid, ValueCardSummary, valueCardFigure } from './OverviewCards'
import { MapCard } from './MapCard'
import { formatTimestamp } from '../../../../utils/timezone'

export { tones } from './ink'

/** One document row: its label and value, and a chevron when it opens something. */
export function RowButton({ row, doc, ink, md: wide, value, active, busy, editing, press, menu, unsaved, copies, testID, last, reportError }: {
  /** Ends a card, which needs no line under it. */
  last?: boolean
  row: CatalogRow; doc: CatalogScreenDocument; ink: CatalogInk; md: boolean; value?: string; active: boolean; busy: boolean; editing?: boolean; press(row: CatalogRow): void; menu?: boolean; unsaved?: boolean; copies?: boolean; testID?: string; reportError: DashboardHost['reportError']
}) {
  const link = useLink()
  const image = useImage()
  const scheme = useInkScheme()
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [failedImage, setFailedImage] = useState<string>()
  const imageUrl = row.image
  const imageFailed = Boolean(imageUrl && failedImage === imageUrl)
  const card = doc.row_style === 'cards'
  // An outlined card is a setting with its value in large type, as Airbnb's calendar settings: ringed, never raised.
  const valueCard = card && Boolean(row.outlined)
  const bodyText = { color: ink.secondary, fontSize: doc.presentation.body_size }
  const inlineLink = { color: ink.text, fontSize: doc.presentation.body_size, textDecorationLine: 'underline' as const, fontWeight: '500' as const }
  if (row.status_rows) {
    const title = <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
      <Text style={{ color: ink.text, fontSize: 18, fontWeight: '600', flexShrink: 1 }}>{row.label}</Text>
      {row.badge ? <StatusDot booking tone={row.badge.tone} ink={ink} /> : null}
    </View>
    return <View testID={testID ?? `catalog-${row.id}`} style={{ backgroundColor: ink.muted, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12, marginBottom: 16 }}>
      {row.to ? <Pressable {...link(row.to, () => press(row))}
        style={{ minHeight: 44, justifyContent: 'center' }}>{title}</Pressable> : title}
      {row.status_rows.map(channel => {
        const label = `${channel.label}, ${channel.badge.label}`
        const content = <><Text style={{ color: ink.text, fontSize: 16 }}>{channel.label}</Text><StatusDot booking tone={channel.badge.tone} ink={ink} /></>
        const style = { flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'center' as const, minHeight: 44 }
        return channel.to
          ? <Pressable key={channel.id} testID={`catalog-${channel.id}`} accessibilityLabel={label} style={style}
            {...link(channel.to, () => press({ id: channel.id, label: channel.label, to: channel.to }))}>{content}</Pressable>
          : <View key={channel.id} testID={`catalog-${channel.id}`} accessible accessibilityLabel={label} style={style}>{content}</View>
      })}
    </View>
  }
  if (row.explanation) {
    const { title, detail, close_label } = row.explanation
    return <>
      <Pressable accessibilityRole="button" testID={`catalog-${row.id}`} onPress={() => setOpen(true)}
        style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
        <Text style={inlineLink}>{row.label}</Text>
      </Pressable>
      <DocumentSheet visible={open} sheet={{ id: 'catalog-explanation', accessibility_label: title, close_label, compact_below: 768, max_width: 480, corner_radius: 20 }}
        ink={ink} busy={false} dismiss={() => setOpen(false)}>
        {() => <View style={{ width: '100%', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24 }}>
          <Text style={{ ...bodyText, lineHeight: doc.presentation.body_size * 1.5 }}>{detail}</Text>
        </View>}
      </DocumentSheet>
    </>
  }
  if (row.card_style === 'money') return <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.eyebrow, row.value, row.summary].filter(Boolean).join(' ')} disabled={busy} {...link(row.to!, () => press(row))}
    style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, ...raisedCard(doc, ink) }}>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Text style={{ color: ink.text, fontSize: 13, lineHeight: 18, fontWeight: '500' as const }}>{row.eyebrow}</Text>
      <Text style={{ color: ink.text, fontSize: 20, lineHeight: 28, fontWeight: '600' as const }}>{row.value}</Text>
      <Text style={bodyText}>{row.label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {row.status ? <View aria-hidden style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.status] }} /> : null}
        <Text style={{ ...bodyText, flexShrink: 1 }}>{row.summary}</Text>
      </View>
    </View>
    <Avatar image={row.image} label={row.label} size={44} ink={ink} />
  </Pressable>
  if (row.map) return <MapCard row={{ ...row, map: row.map }} ink={ink} press={press} card={card} />
  // A sum of money opens as Airbnb's payout: its mark, checked once it is in, over the amount. The pane's header carries the title for a screen reader.
  if (row.heading && row.portrait && row.icon) return <View testID={`catalog-${row.id}`} aria-hidden style={{ alignItems: 'center', gap: 16, paddingBottom: 12 }}>
    <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
      <Picture name={row.icon} size={30} color={ink.text} />
      {row.status === 'success' ? <View style={{ position: 'absolute', right: -6, bottom: -4, borderRadius: 14, backgroundColor: ink.background, padding: 2 }}><Picture name="i-lucide-circle-check" size={22} color={tones(ink).success} /></View> : null}
    </View>
    <Text style={{ color: ink.text, fontSize: 36, lineHeight: 46, letterSpacing: -0.9, textAlign: 'center', fontWeight: '600' as const }}>{row.label}</Text>
  </View>
  if (row.ledger) return <View testID={`catalog-${row.id}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 6, ...(row.ledger === 'total' ? { marginTop: 10, paddingTop: 16, borderTopWidth: 1, borderColor: ink.border } : {}) }}>
    <View style={{ flexShrink: 1 }}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: row.ledger === 'total' ? '600' : undefined }}>{row.label}</Text>
      {row.summary ? <Text style={{ color: ink.secondary, fontSize: 13, lineHeight: 18 }}>{row.summary}</Text> : null}
    </View>
    <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'], fontWeight: row.ledger === 'total' ? '600' : undefined }}>{row.value}</Text>
  </View>
  // A record about a person leads with them: their picture, the rest of the party raised beside it, then the group's name, all centred.
  if (row.heading && row.portrait) {
    const size = row.image_size ?? (row.avatars_more ? wide ? 112 : 84 : wide ? 144 : 108)
    const [name, tall] = row.image_size ? [24, 32] : wide ? [32, 40] : [28, 36]
    const rest = size * 0.6
    return <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
      {row.avatars?.map((person, index) => <View key={person.label + index} style={{ flexDirection: 'row', alignItems: 'flex-start', marginBottom: 8 }}>
        <View accessibilityLabel={person.label} style={row.avatars_more ? { marginTop: 12 } : null}><Avatar image={person.image} label={person.label} size={size} ink={ink} /></View>
        {row.image ? <Image accessibilityIgnoresInvertColors source={image(row.image)} resizeMode="cover" style={{ alignSelf: 'flex-end', width: rest + 4, height: rest + 4, borderRadius: 10, marginLeft: -16, borderWidth: 2, borderColor: ink.card }} /> : null}
        {row.avatars_more ? <View accessibilityLabel={row.avatars_more.spoken} style={{ width: rest, height: rest, borderRadius: rest / 2, marginLeft: -16, borderWidth: 3, borderColor: ink.background, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
          <Text style={{ color: ink.text, fontSize: 16, fontWeight: '600' as const }}>{row.avatars_more.label}</Text></View> : null}
      </View>)}
      <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontSize: name, lineHeight: tall, textAlign: 'center', fontWeight: '600' as const }}>{row.label}</Text>
      {row.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size, textAlign: 'center' }}>{row.summary}</Text> : null}
      {row.lines?.map(line => <Text key={line} style={{ color: ink.secondary, fontSize: doc.presentation.body_size, textAlign: 'center' }}>{line}</Text>)}
    </View>
  }
  // A heading row is the record's bold title, with the line under it that names who it belongs to, and their faces.
  // Its status is a line of that text, never a badge.
  const face = 36
  if (row.heading) return <View style={{ paddingVertical: 8 }}>
    <View>
      <Text accessibilityRole="header" aria-level={2} style={{ color: ink.text, fontSize: doc.presentation.title_size + 6, lineHeight: (doc.presentation.title_size + 6) * 1.3, fontWeight: '600' as const }}>{row.label}</Text>
      {row.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{row.summary}</Text> : null}
      {row.avatars?.length ? <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 16 }}>
        {row.avatars.map((person, index) => <View key={person.label + index} accessibilityLabel={person.label} style={{ width: face + 4, height: face + 4, borderRadius: face / 2 + 2, marginLeft: index ? -8 : 0, borderWidth: 2, borderColor: ink.background,
          alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: ink.muted }}>
          <Avatar image={person.image} label={person.label} size={face} ink={ink} />
        </View>)}
        {row.avatars_more ? <View accessibilityLabel={row.avatars_more.spoken} style={{ width: face - 4, height: face - 4, borderRadius: face / 2 - 2, marginLeft: -8, borderWidth: 2, borderColor: ink.background, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
          <Text style={{ color: ink.text, fontSize: 12, fontWeight: '600' as const }}>{row.avatars_more.label}</Text></View> : null}
      </View> : null}
    </View>
  </View>
  // A footnote is the card above's small print, its link underlined at the end, as Airbnb's Learn more.
  if (row.footnote) return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, marginTop: card ? -8 : 12, marginBottom: 16 }}>
    <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{row.label}</Text>
    {row.value && row.external_url ? <Pressable testID={`catalog-${row.id}`} {...link(row.external_url, () => press(row))}>
      <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size, textDecorationLine: 'underline', fontWeight: '500' as const }}>{row.value}</Text></Pressable> : null}
  </View>
  // Labelled values side by side on a muted card, as check-in beside checkout: the last column sits against the right edge.
  // A card with somewhere to go opens it, as the stay's dates open their editor.
  if (row.columns?.length && !card) return <Pressable accessible accessibilityLabel={row.label} testID={`catalog-${row.id}`} disabled={!row.to} {...(row.to ? link(row.to, () => press(row)) : {})} style={{ flexDirection: 'row', padding: 16, marginVertical: 8, borderRadius: 12, backgroundColor: ink.muted }}>
    {row.columns.map((column, index) => { const last = index === row.columns!.length - 1 && index > 0
      return <View key={column.label} style={{ flex: 1, alignItems: last ? 'flex-end' : 'flex-start', ...(index < row.columns!.length - 1 ? { borderRightWidth: 1, borderRightColor: ink.border, paddingRight: 16, marginRight: 16 } : {}) }}>
        <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600' as const }}>{column.label}</Text>
        <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size, lineHeight: doc.presentation.body_size * 1.5, textAlign: last ? 'right' : 'left', marginTop: 4 }}>{column.value}</Text>
      </View> })}
  </Pressable>
  if (doc.row_style === 'values') {
    // A setting: what it is in grey, what it is set to in bold at the row's end, or only its name where the row is a deed.
    const words = { fontSize: doc.presentation.body_size + 1, lineHeight: 22 }
    const toned = row.status ? tones(ink)[row.status] : undefined
    return <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.value].filter(Boolean).join(' ')} disabled={busy || !row.to && !row.action} aria-disabled={busy} {...(row.to ? link(row.to, () => press(row)) : row.action ? { role: 'button' as const, onPress: () => press(row) } : {})}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingVertical: 12, borderBottomWidth: row.value === undefined ? 0 : 1, borderBottomColor: ink.border }}>
      <Text style={{ ...words, flexShrink: row.value === undefined ? 1 : 0, maxWidth: row.value === undefined ? undefined : '50%', color: row.value === undefined ? toned ?? ink.text : ink.secondary, fontWeight: row.value === undefined ? '500' as const : '400' as const }}>{row.label}</Text>
      {row.value === undefined ? null : <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 16 }}>
        {row.image ? <Image accessibilityIgnoresInvertColors source={image(row.image)} resizeMode="cover" style={{ width: 72, height: 48, borderRadius: 8, backgroundColor: ink.muted }} /> : null}
        <Text numberOfLines={1} style={{ ...words, flexShrink: 1, textAlign: 'right', color: toned ?? ink.text, fontWeight: '600' as const, ...row.image !== undefined && { textDecorationLine: 'underline' as const } }}>{row.value}</Text></View>}
    </Pressable>
  }
  if (row.checked !== undefined) return <ToggleRow compact={doc.compact_sheet} label={row.label} value={row.checked} setValue={() => press(row)} disabled={busy} ink={ink} />
  const to = editing ? row.remove?.to : row.to
  // Airbnb's record of a request to a person: its words are read, its state stands at the end, and one outlined button opens it.
  const foot = Boolean(row.open_label && row.to && row.avatar && !card && !editing && !menu)
  const opens = !foot && Boolean(to && !row.action || !editing && row.external_url)
  // A row that leaves Blawby, to a link of its own or one its request answers with (Stripe's dashboard), ends in the outbound arrow, not the chevron.
  const leaves = !editing && Boolean(row.external_url && !to || row.action?.kind === 'request' && row.action.open_response_url)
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
  const line = last ? {} : { borderBottomWidth: 1, borderBottomColor: ink.border }
  // A list row's state colours its words and icon, as Vue's readiness line: amber for a shortage, red when it is urgent.
  const tone = row.status && !card && row.status !== 'neutral' ? tones(ink)[row.status] : undefined
  const cut = Boolean(row.clamp && clipped && !expanded)
  const named = Boolean(!card && !editing && !menu && row.action?.label && row.action.label !== row.label && row.action.label !== shown && !row.value_detail)
  if (row.pill_action && !editing) return <Pressable testID={`catalog-${row.id}`} disabled={busy || waiting} {...nav}
    style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 22,
      borderWidth: 1, borderColor: ink.border, paddingHorizontal: 14 }}>
    {row.icon ? <Picture name={row.icon} size={18} color={ink.text} /> : null}
    <Text style={{ color: ink.text, fontWeight: '500' as const }}>{row.label}</Text>
  </Pressable>
  if (row.button === 'primary' && !editing) return <View style={{ gap: 8, marginVertical: 8 }}>
    <PrimaryButton testID={`catalog-${row.id}`} label={row.label} disabled={busy || waiting || Boolean(row.disabled)} ink={ink} pressable={nav} />
    {shown ? <Text style={bodyText}>{shown}</Text> : null}
  </View>
  if (row.button === 'quiet' && !editing) return <View style={{ marginTop: 16, marginBottom: 8 }}><QuietButton testID={`catalog-${row.id}`} label={row.label} ink={ink} pressable={nav} /></View>
  if (row.paragraph) return <View testID={`catalog-${row.id}`} style={{ gap: 12, paddingVertical: 20 }}>
    <Clamped text={row.label} lines={row.clamp?.lines ?? 4} open={expanded} measured={setClipped} style={bodyText} />
    {row.clamp && clipped && !expanded ? <Pressable accessibilityRole="button" onPress={() => setExpanded(true)}><Text style={{ color: ink.text, textDecorationLine: 'underline', fontWeight: '600' }}>{row.clamp.more}</Text></Pressable> : null}
  </View>
  // An amount sits on its row's first line when a second one follows, as Airbnb's payments; beside a picture it is centred with it.
  const topped = endValue !== undefined && !card && !row.image && !row.avatar && (shown || row.lines?.length) ? { alignSelf: 'flex-start' as const } : undefined
  const body = <Pressable testID={testID ?? `catalog-${row.id}`} accessibilityLabel={row.action?.kind === 'request' && row.action.label === row.label ? row.label : [row.label, valueCard ? row.summary : shown, row.photo_summary, ...(row.lines ?? []), row.note?.label, row.badge?.dot_only && row.badge.label, valueCard ? row.value : endValue, row.value_detail, named && row.action!.label, !card && !foot && row.open_label].filter(Boolean).join(' ')}
    accessibilityHint={row.action?.kind === 'request' && row.action.label === row.label ? [shown, ...(row.lines ?? [])].filter(Boolean).join(' ') || undefined : undefined} aria-disabled={busy || waiting} aria-selected={active}
    disabled={busy || waiting || !((!editing && row.action) || to && !foot || (!editing && row.external_url) || copying || row.jump)} {...(foot ? {} : nav)} {...(menu ? { role: 'menuitem' as const } : {})}
    style={row.hero ? { minHeight: 400, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 } : valueCard
      ? { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 20, marginBottom: 16, borderRadius: 16, borderWidth: 1, borderColor: active ? ink.text : ink.border, backgroundColor: ink.background }
      : card
      // An editor card: a status sits flat on the muted ground, every other card is raised, and the open one is ringed.
      ? { flexDirection: 'row', alignItems: 'center', gap: 16, padding: 20, marginBottom: 16, borderRadius: 12, borderWidth: 2, borderColor: active ? ink.secondary : 'transparent',
        backgroundColor: row.status ? ink.muted : ink.card, ...(row.status ? {} : { shadowColor: ink.shadow, shadowOpacity: 0.08, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 3 }) }
      : { flexDirection: 'row', alignItems: 'center', gap: doc.presentation.gap, minHeight: doc.compact_sheet ? 48 : 56, paddingVertical: doc.compact_sheet ? 8 : 12, ...overflow ? { flex: 1 } : cut || row.outlined || foot ? {} : line, paddingStart: row.selected_marker ? 10 : undefined, backgroundColor: active && row.selected_marker ? ink.muted : active ? ink.card : undefined }}>
    {active && row.selected_marker ? <View aria-hidden style={{ position: 'absolute', start: 0, top: 6, bottom: 6, width: 3, borderRadius: 2, backgroundColor: ink.accent }} /> : null}
    {doc.image_size || row.image_size || row.avatar ? row.avatar ? <Avatar image={row.image} label={row.avatar_name ?? row.label} size={row.image_size ?? doc.image_size ?? 40} ink={ink} mark={row.avatar_mark} more={row.avatar_more} />
      : imageUrl && !imageFailed ? <Image accessibilityIgnoresInvertColors source={image(imageUrl)} resizeMode={row.image_fit ?? 'cover'}
        onError={({ nativeEvent }) => {
          setFailedImage(imageUrl)
          if (Platform.OS !== 'web') void reportError(new Error('Native image failed to load'), 'Dashboard screen', {
            kind: 'image_load_failure', surface: 'catalog', resource_type: 'catalog_row', resource_id: row.id, reason: nativeEvent.error,
          })
        }}
        style={{ width: row.image_size ?? doc.image_size ?? 40, height: row.image_size ?? doc.image_size ?? 40, borderRadius: 12 }} />
        // A record without a picture keeps the picture's footprint: its icon, if any, on a muted tile, so rows with and without one line up.
        : row.icon || row.image === null || imageFailed ? <View style={{ width: row.image_size ?? doc.image_size ?? 40, height: row.image_size ?? doc.image_size ?? 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
          {row.icon ? <Picture name={row.icon} size={Math.round((row.image_size ?? doc.image_size ?? 40) * 7 / 12)} color={ink.text} />
            : imageFailed ? <Text style={{ color: ink.text, fontWeight: '600' }}>{[...row.label][0]?.toUpperCase()}</Text> : null}</View> : null
      : row.icon && !card ? <Picture name={row.icon} size={22} color={tone ?? ink.text} /> : null}
    {row.hero ? <View style={{ alignItems: 'center', gap: 12, width: '100%' }}>
      <Text style={{ color: ink.text, fontSize: 44, lineHeight: 56, fontWeight: '600', textAlign: 'center' }}>{shown}</Text>
      <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, textAlign: 'center' }}>{row.label}</Text>
    </View> : valueCard ? <ValueCardSummary row={row} ink={ink} /> : card ? <CardSummary row={row} ink={ink} shown={shown} /> : <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {row.badge?.dot_only ? <StatusDot booking tone={row.badge.tone} ink={ink} /> : null}
        {row.swatch ? <View testID={`swatch-${row.id}`} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: scheme === 'dark' ? row.swatch.dark : row.swatch.light }} /> : null}
        <Text numberOfLines={row.label_lines} ellipsizeMode="tail" style={{ flexShrink: 1, minWidth: 0, color: row.action?.kind === 'delete_account' || row.action?.kind === 'delete_workspace' ? ink.accent : tone ?? ink.text, fontSize: doc.presentation.title_size, fontWeight: foot ? '600' as const : '500' as const }}>{row.label}</Text>
      </View>
      {row.clamp && !editing ? <Clamped text={[shown, ...row.lines ?? []].filter(Boolean).join('\n')} lines={row.clamp.lines} open={expanded} measured={setClipped}
        style={bodyText} /> : <>
        {shown ? <Text numberOfLines={row.summary_lines} style={bodyText}>{row.summary_style === 'email' && shown === row.summary ? shown.replace(/[@.]/g, '$&\u200B') : shown}</Text> : null}
        {row.note && !foot ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <View aria-hidden style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tones(ink)[row.note.status] }} />
          <Text style={bodyText}>{row.note.label}</Text>
        </View> : null}
        {row.lines?.map(line => <Text key={line} style={bodyText}>{line}</Text>)}</>}
      {row.photos?.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        {row.photos.map((photo, index) => <Image key={photo + index} accessibilityIgnoresInvertColors source={{ uri: photo }} resizeMode="cover"
          style={{ width: 96, height: 96, borderRadius: 8, backgroundColor: ink.muted }} />)}</View> : null}
    </View>}
    {endValue !== undefined || row.value_detail && !valueCard && !foot ? <View style={{ alignItems: 'flex-end', flexShrink: 0, ...topped }}>
      {endValue !== undefined ? <Text style={valueCard ? { ...valueCardFigure, color: ink.text } : { color: ink.text, fontSize: doc.presentation.title_size, fontVariant: ['tabular-nums'], fontWeight: '600' as const }}>{endValue}</Text> : null}
      {row.value_detail ? <Text style={{ ...bodyText, textAlign: 'right' }}>{row.value_detail}</Text> : null}
    </View> : null}
    {/* A row's own action names itself at its end, as Airbnb's Connect or Log out this device, when its label says something the row does not. */}
    {named ? <Text style={{ color: ink.text, fontSize: doc.presentation.body_size, textDecorationLine: 'underline', fontWeight: '500' as const }}>{row.action!.label}</Text> : null}
    {(row.avatar || valueCard && row.image === undefined) && row.icon ? <Picture name={row.icon} size={20} color={ink.text} /> : null}
    {row.open_label && !card && !foot ? <View style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: ink.border }}><Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{row.open_label}</Text></View>
      : leaves && (!card || row.status) ? <Picture name="i-lucide-arrow-up-right" size={20} color={ink.secondary} />
      : opens && (!card || row.status) && !valueCard && <View style={topped && { ...topped, marginTop: 3 }}><ChevronRight size={20} color={ink.secondary} /></View>}
  </Pressable>
  // Read more sits under the clamped words, outside the row's own control, and shows the rest in place.
  if (cut) return <View style={line}>{body}
    <Pressable accessibilityRole="button" accessibilityHint={row.label} onPress={() => setExpanded(true)} style={{ alignSelf: 'flex-start', paddingBottom: 12 }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.body_size, textDecorationLine: 'underline', fontWeight: '500' as const }}>{row.clamp!.more}</Text></Pressable></View>
  if (row.outlined && !card) return <View style={{ borderWidth: 1, borderColor: ink.border, borderRadius: 12, marginBottom: 12, paddingHorizontal: 12 }}>
    {body}
    {row.inline_action ? <Pressable accessibilityRole="button" accessibilityHint={row.label} disabled={busy}
      onPress={() => press({ ...row, action: row.inline_action })} style={{ minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' }}>
      <Text style={inlineLink}>{row.inline_action.label}</Text>
    </Pressable> : null}
  </View>
  if (foot) return <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? 16 : 0, ...line, ...(wide ? {} : { paddingBottom: 16 }) }}>
    {wide ? <View style={{ flex: 1 }}>{body}</View> : body}
    {row.note || row.value_detail ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, ...(wide ? {} : { paddingBottom: 12 }) }}>
      {row.note ? <View aria-hidden style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tones(ink)[row.note.status] }} /> : null}
      <Text style={row.note ? { ...bodyText, color: ink.text, fontWeight: '600' as const } : bodyText}>{row.note?.label ?? row.value_detail}</Text>
    </View> : null}
    <Pressable testID={`catalog-${row.id}-open`} accessibilityHint={row.label} disabled={busy} {...link(row.to, () => press(row))}
      style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: ink.text, paddingHorizontal: 24 }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.body_size, fontWeight: '500' as const }}>{row.open_label}</Text></Pressable>
  </View>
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

/** The full-width primary button: a document's primary row, and a control's one committing action. */
export function PrimaryButton({ label, disabled, ink, testID, pressable }: {
  label: string; disabled: boolean; ink: CatalogInk; testID?: string; pressable: Partial<React.ComponentProps<typeof Pressable>>
}) {
  return <Pressable testID={testID} accessibilityRole="button" aria-disabled={disabled} disabled={disabled} {...pressable}
    style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 8, padding: 12, backgroundColor: disabled ? ink.disabled_fill : ink.text }}>
    <Text style={{ color: disabled ? ink.disabled : ink.background, fontWeight: '600' as const }}>{label}</Text>
  </Pressable>
}

/** The raised surface a money card and a card of rows share. */
const raisedCard = (doc: CatalogScreenDocument, ink: CatalogInk) => ({ padding: doc.presentation.card_padding, marginTop: 12, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card,
  shadowColor: ink.shadow, shadowOpacity: doc.presentation.shadow_opacity, shadowRadius: doc.presentation.shadow_radius, shadowOffset: { width: 0, height: doc.presentation.shadow_offset_y }, elevation: 3 })

/** The full-width grey button under a card's or a list's part, as Airbnb's View all details. */
export function QuietButton({ label, ink, testID, pressable }: { label: string; ink: CatalogInk; testID?: string; pressable: Partial<React.ComponentProps<typeof Pressable>> }) {
  return <Pressable testID={testID} {...pressable} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: ink.border }}>
    <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{label}</Text>
  </Pressable>
}

/** A person's round picture over their name's first letter, as Vue's `UAvatar`: the letter shows while the picture loads, and in its place if it cannot. */
export function Avatar({ image, label, size, ink, mark, more }: { image?: string | null; label: string; size: number; ink: CatalogInk; mark?: CatalogRow['avatar_mark']; more?: CatalogRow['avatar_more'] }) {
  const [failed, setFailed] = useState<string>()
  const [drawn, setDrawn] = useState<string>()
  const source = useImage()
  // The channel's mark sits over the circle's corner and the rest of the party overlaps its side, as Vue's reservation.
  if (mark || more) return <View style={{ flexDirection: 'row', alignItems: 'center' }}>
    <View><Avatar image={image} label={label} size={size} ink={ink} />
      {mark ? <Image accessibilityLabel={mark.label} source={source(mark.url)} style={{ position: 'absolute', right: -4, bottom: -4, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: ink.background }} /> : null}</View>
    {more ? <View accessibilityLabel={more.label} style={{ marginLeft: -8, width: 32, height: 32, borderRadius: 16, borderWidth: 2, borderColor: ink.background, backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontSize: 12, fontWeight: '600' as const }}>{more.text}</Text></View> : null}
  </View>
  return <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}>
    {/* The initial stands in for the picture until it has drawn, and where it fails; a drawn picture shows alone. */}
    {image && drawn === image ? null : <Text style={{ color: ink.text, fontWeight: '600' as const, ...(size > 72 ? { fontSize: size * 0.4, lineHeight: size * 0.5 } : {}) }}>{[...label][0]?.toUpperCase()}</Text>}
    {image && failed !== image ? <Image accessibilityIgnoresInvertColors source={source(image)} onLoad={() => setDrawn(image)} onError={() => setFailed(image)} resizeMode="cover"
      style={{ position: 'absolute', top: 0, left: 0, width: size, height: size }} /> : null}
  </View>
}

/** Words shown to `lines` lines; an unclamped copy laid out unseen at the same width says whether any were cut. */
export function Clamped({ text, lines, open, measured, style }: { text: string; lines: number; open: boolean; measured(clipped: boolean): void; style: TextStyle }) {
  const heights = useRef({ shown: 0, full: 0 })
  const settle = (key: 'shown' | 'full', height: number) => { heights.current[key] = height; if (heights.current.shown && heights.current.full) measured(heights.current.full > heights.current.shown + 1) }
  return <View>
    <Text numberOfLines={open ? undefined : lines} onLayout={event => settle('shown', event.nativeEvent.layout.height)} style={style}>{text}</Text>
    {/* The measuring copy is laid out and never shown: hidden on the web, so the page's text, search and copy read the words once. */}
    {open ? null : <Text aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" onLayout={event => settle('full', event.nativeEvent.layout.height)}
      style={[style, { position: 'absolute', left: 0, right: 0, top: 0 }, Platform.OS === 'web' ? { visibility: 'hidden' } as TextStyle : { opacity: 0 }]}>{text}</Text>}
  </View>
}

/** The rows of a document in its groups, in order; a group with no rows is not shown. */
export function RowGroups({ doc, ink, md, valueFor, route, busy, editing, visible, press, unsaved, copies, anchor, go, reportError }: {
  doc: CatalogScreenDocument; ink: CatalogInk; md: boolean; go(to: string): void; valueFor(row: CatalogRow): string | undefined; route?: string; busy: boolean; unsaved?: boolean; editing?: boolean; visible(row: CatalogRow): boolean; press(row: CatalogRow): void; copies?: boolean
  reportError: DashboardHost['reportError']
  /** Each shown group's view by its id, for a row that jumps to it. */
  anchor?(id: string, view: React.ComponentRef<typeof View> | null): void
}) {
  const groups: { id?: string; label?: string; empty_label?: string; empty_illustration?: string; to?: string; summary?: string; card?: string }[] = doc.groups?.filter(group => !group.list) ?? [{}]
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
  const button = (row: CatalogRow, menu = false, last = false) => <RowButton key={row.id} last={last} row={row} doc={doc} ink={ink} md={md} value={menu ? '' : valueFor(row)} busy={busy} unsaved={unsaved} editing={editing} copies={copies} reportError={reportError} press={row_ => { setAdding(false); press(row_) }}
    active={Boolean(row.to && opened(row))} menu={menu} />
  const top = (group: (typeof groups)[number]) => <>
    {heading(group)}
    {group.summary ? <Text style={{ color: ink.secondary, fontSize: 14, paddingBottom: 4 }}>{group.summary}</Text> : null}
  </>
  const shownIn = (group: (typeof groups)[number]) => doc.rows.filter(row => visible(row) && (!doc.groups || row.group === group.id) && !(doc.add_detail_label && row.optional_detail))
  const drawn = (group: (typeof groups)[number]) => {
    const rows = shownIn(group)
    if (!rows.length && group.empty_label) return <View key={group.id}>
      {top(group)}
      {group.empty_illustration ? <EmptyPanel title={group.empty_label} illustration={group.empty_illustration} ink={ink} />
        : <Text style={{ color: ink.secondary, paddingVertical: 8 }}>{group.empty_label}</Text>}</View>
    const tiles = doc.row_style === 'grid' ? rows.filter(row => row.image) : []
    const list = rows.filter(row => !tiles.includes(row))
    return rows.length ? <View key={group.id ?? 'screen'} ref={group.id && anchor ? view => anchor(group.id!, view) : undefined}>
      {top(group)}
      {tiles.length ? <TileGrid rows={tiles} ink={ink} press={row => { setAdding(false); press(row) }} /> : null}
      {list.map((row, index) => {
        if (editing || !row.pill_action) return button(row, false, Boolean(group.card) && row === rows.at(-1) && ends(group))
        if (list[index - 1]?.pill_action) return null
        const nextRow = list.findIndex((candidate, at) => at > index && !candidate.pill_action)
        return <View key={row.id} style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 8, marginVertical: 12 }}>
          {list.slice(index, nextRow === -1 ? undefined : nextRow).map(action => button(action))}
        </View>
      })}
    </View> : null
  }
  const cardOf = (id: string) => groups.filter(group => group.card === id && shownIn(group).length)
  const ends = (group: (typeof groups)[number]) => cardOf(group.card!).at(-1) === group
  return <>{groups.map(group => {
    if (!group.card) return drawn(group)
    const shared = cardOf(group.card)
    return shared[0] === group ? <View key={group.id} testID={`catalog-card-${group.card}`} style={{ ...raisedCard(doc, ink), marginBottom: 12 }}>{shared.map(drawn)}</View> : null
  })}{optional.length ? <View key="add-detail">
    <Pressable accessibilityRole="button" aria-expanded={adding} onPress={() => setAdding(open => !open)} style={{ minHeight: 56, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontSize: doc.presentation.title_size, fontWeight: '600' }}>{doc.add_detail_label}</Text></Pressable>
    {adding ? <View accessibilityRole="menu">{optional.map(row => button(row, true))}</View> : null}
  </View> : null}</>
}
