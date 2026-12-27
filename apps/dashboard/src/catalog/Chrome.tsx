import React, { useContext, useState } from 'react'
import { Image, Pressable, View, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { CatalogRow, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { Picture } from '../Picture'
import { SearchField, SelectField } from '../FormControls'
import { Chip, ChipRow } from '../Chips'
import { SaveBar, SurfaceInset } from '../SaveBar'
import { Button } from '../agreement/ui'
import { useImage, useLink } from './link'
import { tones, type CatalogInk } from './ink'
import { bookingStatusInk, dashboardHeaderButton, dashboardStatusDot } from '../../../../shared/dashboard-presentation'

export function StatusDot({ tone, ink, booking }: { booking?: boolean; tone: NonNullable<CatalogRow['badge']>['tone']; ink: CatalogInk }) {
  return <View testID={`status-dot-${tone}`} aria-hidden style={[dashboardStatusDot, { backgroundColor: booking ? ink[bookingStatusInk[tone]] : tones(ink)[tone] }]} />
}

type Go = (to: string, replace?: boolean) => void

/** A step that changes the period in place (previous, today, next); every other toolbar item is an action. */
const isStep = (item: CatalogRow) => Boolean(item.replace)
/** A document's toolbar actions, not its period steps nor a "more" that appends to a list; where the host draws no header, the header's actions join them, a menu as its choices, so they stay reachable. */
export const toolbarActions = (doc: CatalogScreenDocument, headless = false): CatalogRow[] => [...doc.toolbar?.filter(item => !isStep(item) && !item.append) ?? [],
  ...headless ? (doc.header_actions ?? []).flatMap(item => item.menu ? item.menu.map(choice => ({ ...choice, icon: item.icon })) : [item]) : []]

/** A secondary action: an outlined button with its picture and label; compact, its picture alone, named for assistive technology. One with an action of its own runs it where the screen gives `press`. */
export function ActionButton({ item, ink, go, press, compact = false }: { item: CatalogRow; ink: CatalogInk; go: Go; press?(item: CatalogRow): void; compact?: boolean }) {
  const link = useLink()
  const bare = compact && item.icon
  const run = item.action && press ? () => press(item) : undefined
  return <Pressable testID={`catalog-${item.id}`} accessibilityLabel={item.label} disabled={!item.to && !run} {...(item.to ? link(item.to, () => go(item.to!, item.replace)) : { role: 'button' as const, onPress: run })}
    style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 40, ...bare ? { width: 40 } : { paddingHorizontal: 14 },
      borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: hovered ? ink.muted : ink.background })}>
    {item.icon ? <Picture name={item.icon} size={bare ? 20 : 18} color={ink.text} /> : null}
    {bare ? null : <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{item.label}</Text>}</Pressable>
}

/** A calendar header action: a filled circle with its picture, the same in every calendar view and in the first paint (dashboard-calendar-frame.ts). */
export function RoundButton({ label, icon: Icon, ink, onPress, to, selected, disabled, testID }: {
  label: string; icon: string | React.ComponentType<{ size?: number; color?: string }>; ink: Pick<CatalogInk, 'border' | 'text' | 'secondary'>
  onPress(): void; to?: string; selected?: boolean; disabled?: boolean; testID?: string
}) {
  const link = useLink()
  const { size, icon } = dashboardHeaderButton
  const color = disabled ? ink.secondary : ink.text
  return <Pressable testID={testID} accessibilityLabel={label} disabled={disabled} accessibilityState={selected === undefined ? undefined : { selected, expanded: selected }}
    {...(to && !disabled ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })}
    style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.border }}>
    {typeof Icon === 'string' ? <Picture name={Icon} size={icon} color={color} /> : <Icon size={icon} color={color} />}
  </Pressable>
}

/** The document's action pill, as the listing editor's View: centred in the pane's footer, below the content, which scrolls clear of it, and clear of the home indicator. */
export function FooterAction({ item, ink, go }: { item: CatalogRow; ink: CatalogInk; go: Go }) {
  const link = useLink()
  const { bottom } = useSafeAreaInsets()
  return <View style={{ alignItems: 'center', paddingTop: 12, paddingBottom: 12 + bottom, backgroundColor: ink.background }}>
    <Pressable testID={`catalog-${item.id}`} accessibilityLabel={item.label} disabled={!item.to} {...(item.to ? link(item.to, () => go(item.to!, item.replace)) : { role: 'button' as const })}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, paddingHorizontal: 24, borderRadius: 999, backgroundColor: ink.text }}>
      {item.icon ? <Picture name={item.icon} size={20} color={ink.background} /> : null}
      <Text style={{ color: ink.background, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{item.label}</Text></Pressable>
  </View>
}

/** The document's one step, filled across the foot of the pane, under its small print. */
export function PinnedAction({ item, ink, busy, go, press }: { item: CatalogRow; ink: CatalogInk; busy: boolean; go: Go; press(row: CatalogRow): void }) {
  const inset = useContext(SurfaceInset)
  return <View style={{ flexShrink: 0, backgroundColor: ink.background }}>
    {item.summary ? <Text style={{ color: ink.secondary, fontSize: 13, lineHeight: 18, paddingHorizontal: inset, paddingVertical: 12 }}>{item.summary}</Text> : null}
    <View style={{ paddingHorizontal: inset }}><SaveBar ink={ink} fullWidth save={<Button testID={`catalog-${item.id}`} ink={ink} primary commit label={item.label} busy={busy} to={item.to} onPress={() => item.to ? go(item.to) : press(item)} />} /></View>
  </View>
}

/** The period steps: chevrons either side of Today, drawn plainly as Vue drew them, each chevron Vue's 36 by 40 px. */
export function Steps({ items, ink, go }: { items: CatalogRow[]; ink: CatalogInk; go: Go }) {
  const link = useLink()
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
    {items.map(item => {
      return <Pressable key={item.id} testID={`catalog-${item.id}`} accessibilityLabel={item.label} disabled={!item.to} {...(item.to ? link(item.to, () => go(item.to!, item.replace)) : { role: 'button' as const })}
        style={({ hovered }: { hovered?: boolean }) => ({ minHeight: 40, ...item.icon ? { width: 36 } : { minWidth: 40, paddingHorizontal: 12 }, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: hovered ? ink.muted : undefined })}>
        {item.icon ? <Picture name={item.icon} size={20} color={item.to ? ink.text : ink.secondary} /> : <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{item.label}</Text>}</Pressable>
    })}
  </View>
}

/** The views (List, Month, Year) at the start of one row and the period steps at its end; a calendar's actions stand with its controls instead. */
export function ViewBar({ doc, ink, go, press, headless }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go; press(item: CatalogRow): void; headless: boolean }) {
  const steps = doc.toolbar?.filter(isStep) ?? []
  const actions = doc.business_calendar ? [] : toolbarActions(doc, headless)
  const filters = <Filters key={doc.filter_search?.value} doc={doc} ink={ink} go={go} />
  if (!steps.length && !actions.length) return filters
  // A month grid's view bar keeps Vue's 24 px from the toolbar above it and the month heading below it.
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: doc.presentation.gap, ...(doc.date_grid || doc.year_grid) && { marginVertical: 24 - doc.presentation.gap } }}>
    {filters ?? <View />}
    {/* The first action, the screen's own (Add), and the period steps stay in view; the other actions between them are one row that scrolls
        sideways on a narrow screen, as the filter pills do, so none is cut off. */}
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>
      {actions[0] ? <ActionButton item={actions[0]} ink={ink} go={go} press={press} /> : null}
      {actions.length > 1 ? <ChipRow>{actions.slice(1).map(item => <ActionButton key={item.id} item={item} ink={ink} go={go} press={press} />)}</ChipRow> : null}
      {steps.length ? <Steps items={steps} ink={ink} go={go} /> : null}
    </View>
  </View>
}

export function Filters({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const linked = doc.filters?.filter(filter => filter.to) ?? []
  const search = doc.filter_search
  const [text, setText] = useState(search?.value ?? '')
  const [searching, setSearching] = useState(Boolean(search?.value))
  if (doc.filter_menus?.length) {
    const find = (words: string) => { if (search && words !== search.value) go(words ? `${search.to}${search.to.includes('?') ? '&' : '?'}q=${encodeURIComponent(words)}` : search.to, true) }
    return <View style={{ gap: 12 }}>
      {search && searching ? <SearchField label={search.label} value={text} setValue={setText} submit={() => find(text.trim())} autoFocus={!search.value} ink={ink}
        close={{ label: search.close_label, action: () => { setText(''); setSearching(false); find('') } }} /> : null}
      <ChipRow>
        {search && !searching ? <Chip accessibilityRole="button" icon="i-lucide-search" label={search.label} selected={false} ink={ink} onPress={() => setSearching(true)} /> : null}
        {doc.filter_menus.map(menu => <SelectField key={menu.id} label={menu.label} value={menu.value} choices={menu.choices} pill ink={ink} setValue={value => {
            const choice = menu.choices.find(choice => choice.value === value)
            if (choice && choice.value !== menu.value) go(choice.to)
          }} />)}
      </ChipRow>
    </View>
  }
  if (!doc.filter_label || !linked.length) return null
  // Segmented: the choices share one muted track and the chosen one is raised in it. Otherwise each is the shared chip, in one row that scrolls.
  if (doc.filter_style !== 'segmented') return <ChipRow accessibilityRole="tablist" accessibilityLabel={doc.filter_label}>
    {linked.map(filter => <Chip key={filter.value} accessibilityRole="tab" aria-selected={doc.active_filter === filter.value} label={filter.label}
      selected={doc.active_filter === filter.value} ink={ink} onPress={() => go(filter.to!)} />)}
  </ChipRow>
  return <View accessibilityRole="tablist" accessibilityLabel={doc.filter_label} style={{ flexDirection: 'row', gap: 8, padding: 4, borderRadius: 999, backgroundColor: ink.muted, marginBottom: 28 }}>
    {linked.map(filter => {
      const active = doc.active_filter === filter.value
      return <Pressable key={filter.value} accessibilityRole="tab" aria-selected={active} onPress={() => go(filter.to!)}
        style={{ flex: 1, height: 40, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
          ...(active ? { backgroundColor: ink.card, shadowColor: ink.shadow, shadowOpacity: 0.06, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 } : {}) }}>
        <Text style={{ color: active ? ink.text : ink.secondary, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{filter.label}</Text></Pressable>
    })}
  </View>
}

export function EmptyState({ doc, ink, go }: { doc: CatalogScreenDocument; ink: CatalogInk; go: Go }) {
  const empty = doc.empty_title && !doc.fields.length && !doc.issues?.length && !doc.date_grid && !doc.year_grid
    && !doc.intro && !doc.cards?.length && !doc.rows.some(row => !doc.empty_group || row.group === doc.empty_group)
  if (!empty) return null
  return <EmptyPanel title={doc.empty_title!} detail={doc.empty_detail} action={doc.empty_action && { ...doc.empty_action, go }} illustration={doc.empty_illustration} size={doc.empty_image_size} ink={ink} />
}

/**
 * Nothing here yet, Vue's `DashboardEmptyState` (`UEmpty`, outline): a rounded 16 panel ringed in the border colour, its picture (112 px) above a
 * 16 px title in the middle, 16 px apart, padded 16 on a phone, 24 on a tablet and 32 wider; a muted line and a neutral button with a plus under it, as its `description` and `actions`.
 */
export function EmptyPanel({ title, detail, action, illustration, size = 112, ink, testID }: {
  title: string; detail?: string; action?: { label: string; to: string; go: Go }; illustration?: string | import('react-native').ImageSourcePropType; size?: number; ink: CatalogInk; testID?: string
}) {
  const { width } = useWindowDimensions()
  const link = useLink()
  const image = useImage()
  return <View testID={testID} style={{ alignItems: 'center', justifyContent: 'center', gap: 16, padding: width >= 1024 ? 32 : width >= 640 ? 24 : 16,
    borderRadius: 16, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.background }}>
    {illustration ? <Image accessibilityIgnoresInvertColors source={typeof illustration === 'string' ? image(illustration) : illustration} resizeMode="contain" style={{ width: size, height: size }} /> : null}
    <View style={{ alignItems: 'center', gap: 4 }}>
      <Text accessibilityRole="header" style={{ maxWidth: 384, textAlign: 'center', color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{title}</Text>
      {detail ? <Text style={{ maxWidth: 384, textAlign: 'center', color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{detail}</Text> : null}
    </View>
    {action ? <Pressable testID="empty-action" {...link(action.to, () => action.go(action.to))} style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6,
      paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: ink.text, opacity: hovered ? 0.9 : 1 })}>
      <Picture name="i-lucide-plus" size={16} color={ink.background} />
      <Text style={{ color: ink.background, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{action.label}</Text>
    </Pressable> : null}
  </View>
}
