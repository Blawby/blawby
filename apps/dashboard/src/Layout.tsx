import { layoutGridSteps } from '../../../shared/dashboard-grid'
import React, { createContext, memo, useContext, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type TextStyle, type ViewStyle } from 'react-native'
import { Text, TextInput } from './Typography'
import { Modal } from './Dialog'
import { InsertionText, Toggle } from './FormControls'
import { Picture } from './Picture'
import type { DashboardLayoutAction, DashboardLayoutNode, DashboardLayoutStyle, DashboardLayout } from '../../../shared/dashboard-layout'
import { messageTimes } from '../../../shared/message-times'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import type { NotificationSheet } from '../../../shared/today-screen'
import type { DashboardHost, DeviceSnapshot, DeviceCommand } from './host'
import { documentFont } from './fonts'
import { alpha } from './catalog/ink'
import { WebsitePreview } from './WebsitePreview'
import { MenuPopover } from './MenuPopover'
import { useAt, useBreakpoints, type At } from './shell/breakpoints'
import { useColumns } from './shell/columns'
import { ChipRow, chipStyle, useChosenChip } from './Chips'

type Ink = DashboardPresentation['light'] & { error: string }
type OpenMenu = (focus: () => void) => void
type RowMenu = { open: React.RefObject<OpenMenu | null>; hold: OpenMenu; label: string | undefined; touch: boolean; compact: boolean }
interface Props {
  node: DashboardLayoutNode
  styles: DashboardLayout['styles']
  ink: Ink
  origin: string
  embeddingOrigin?: string
  /** The controls whose action is running: each is disabled and its own icon turns to a spinner, while the rest of the screen stays usable. */
  acting: ReadonlySet<string>
  /** An icon of a control whose action is running. */
  pending?: boolean
  /** Each list item's failed change, said on the item until it is acted on again or dismissed. */
  failures: ReadonlyMap<string, ItemFailure>
  dismissFailure(item: string): void
  /** The list item this node is drawn in, which a change made from it reports its failure on. */
  item?: string
  /** The path on screen: a list item that opens it, or a page under it, is the open one, as the conversation beside the inbox. */
  here?: string
  suggestedReplies?: DashboardHost['suggestedReplies']
  action(value: DashboardLayoutAction, node: DashboardLayoutNode, item?: string): void
  search(target: Extract<DashboardLayoutAction, { kind: 'route' }>, key: string, query: string, immediate: boolean): void
  deviceAction(value: DeviceCommand): void
  rowMenu?: RowMenu
  searchTrigger?: { ref: React.RefObject<React.ComponentRef<typeof Pressable> | null>; expanded: boolean }
}
export const commands = {
  enable: 'enableNotifications', retry_enable: 'enableNotifications', disable: 'disableNotifications',
  retry_disable: 'disableNotifications', retry_check: 'notificationState', open_system_settings: 'openSettings',
} as const
const aligned = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', between: 'space-between' } as const

function nativeStyle(s: DashboardLayoutStyle, ink: Ink): ViewStyle {
  return {
    gap: s.gap, paddingHorizontal: s.padding_x, paddingVertical: s.padding_y, minHeight: s.min_height,
    alignItems: s.align && aligned[s.align], justifyContent: s.justify && aligned[s.justify],
    flexGrow: s.grow ? 1 : undefined, flexShrink: s.grow === false ? 0 : s.grow || s.shrink ? 1 : undefined,
    flexWrap: s.wrap ? 'wrap' : undefined, width: s.fill_width ? '100%' : s.width, maxWidth: s.max_width,
    height: s.height, aspectRatio: s.image_ratio, borderRadius: s.radius, borderWidth: s.border_width,
    borderColor: s.border_color && ink[s.border_color], backgroundColor: s.background && ink[s.background],
    ...(s.overlay && { position: 'absolute' as const, right: -4, ...(s.overlay === 'bottom_end' ? { bottom: -4 } : { top: -4 }) }),
    ...(s.shadow && { boxShadow: [{ offsetX: 0, offsetY: s.shadow.offset_y, blurRadius: s.shadow.blur, color: alpha(ink.shadow, s.shadow.opacity) }] }),
  }
}
function textStyle(s: DashboardLayoutStyle, ink: Ink, at: At): TextStyle {
  return {
    color: s.foreground ? ink[s.foreground] : ink.text, ...documentFont(s),
    fontSize: s.from_lg ? at('lg', s.font_size, s.from_lg.font_size) : s.font_size, lineHeight: s.from_lg ? at('lg', s.line_height, s.from_lg.line_height) : s.line_height,
    textAlign: s.text_align === 'start' ? 'auto' : s.text_align === 'end' ? 'right' : s.text_align,
  }
}
/** The tab the arrow keys last chose, until it has drawn selected and taken the focus. */
let keyedTab: string | undefined
/** Whether a list item, or a link in it, opens the path on screen or a page under it. */
function opensHere(node: DashboardLayoutNode, here: string, origin: string): boolean {
  const action = node.action
  if (action?.kind === 'route' && action.presentation === 'page') {
    const path = new URL(action.to, origin).pathname
    if (here === path || here.startsWith(path + '/')) return true
  }
  return Boolean(node.children?.some(child => child.kind !== 'menu' && opensHere(child, here, origin)))
}

export type ItemFailure = { title: string; detail: string; dismiss: string }
/** The device's notification state and what the offer says in each: read by the nodes bound to it, so a new reading draws only those. */
export const DeviceView = createContext<{ device?: DeviceSnapshot; states?: NotificationSheet['states'] }>({})
const deviceBound = (node: DashboardLayoutNode) => /^device_/.test(node.condition ?? '') || /^device_/.test(node.binding ?? '')

/** One node of a server layout. It draws again only for props of its own: a screen's state that a node does not show leaves it as drawn. */
export const Layout = memo(function Layout(props: Props) {
  return deviceBound(props.node) ? <DeviceNode {...props} /> : <LayoutNode {...props} />
})
function DeviceNode(props: Props) {
  const { device, states } = useContext(DeviceView)
  return <LayoutNode {...props} device={device} deviceStates={states} />
}

function LayoutNode(props: Props & { device?: DeviceSnapshot; deviceStates?: NotificationSheet['states'] }) {
  const { node, styles, ink, device, deviceStates, acting } = props
  const at = useAt()
  const busy = acting.has(node.id)
  const item = node.role === 'listitem' ? node.id : props.item
  const failure = node.role === 'listitem' ? props.failures.get(node.id) : undefined
  const [width, setWidth] = useState(0)
  const [drawnImage, setDrawnImage] = useState<string>()
  const control = useRef<React.ComponentRef<typeof Pressable>>(null)
  // The tab the arrow keys chose draws again with the new document; it takes the focus once it has.
  useEffect(() => {
    if (node.role === 'tab' && node.selected && keyedTab === node.id) { keyedTab = undefined; control.current?.focus() }
  }, [node.role, node.selected, node.id])
  const s = node.style ? styles[node.style] : {}
  if (!s) throw new Error('Missing dashboard style ' + node.style)
  const grid = useColumns('layout', s.gap ?? 0, node.kind === 'grid' ? layoutGridSteps(s) : undefined)
  const open = node.role === 'listitem' && props.here !== undefined && opensHere(node, props.here, props.origin)
  // Words that are chosen or not, and change that when pressed, are a filter chip: the one chip every screen draws.
  const chip = node.kind === 'text' && node.action && node.selected !== undefined ? chipStyle(ink, node.selected) : undefined
  const chosenChip = useChosenChip(Boolean(chip && node.selected))
  const frame = chip ? chip.box : open ? { ...nativeStyle(s, ink), backgroundColor: ink.muted, borderRadius: 12 } : nativeStyle(s, ink)
  const label = chip ? chip.label : textStyle(s, ink, at)
  const current = device && deviceStates?.[device.status]
  const detail = current?.show_offer_detail ? current.detail : undefined
  if (node.condition === 'device_detail' && !detail) return null
  if (node.condition === 'device_error') return null

  const searchToggle = Platform.OS === 'web' && node.kind === 'row'
    ? node.children?.find(child => child.kind === 'icon' && child.input_key && child.action?.kind === 'route') : undefined
  const searchExpanded = Boolean(searchToggle && node.children?.some(child => child.kind === 'search' && child.input_key === searchToggle.input_key))
  const renderChild = (child: DashboardLayoutNode, rowMenu?: RowMenu) => <Layout key={child.id} {...props} item={item} pending={busy && child.kind === 'icon'} node={child} rowMenu={rowMenu}
    searchTrigger={child === searchToggle ? { ref: control, expanded: searchExpanded } : undefined} />
  const aria = { testID: node.id, accessibilityLabel: node.accessibility_label, role: node.role,
    'aria-selected': node.selected, accessibilityState: node.selected === undefined ? undefined : { selected: node.selected } }

  if (node.binding === 'device_actions') return <>{current?.actions.map(action =>
    <Pressable key={action.kind} testID={node.id} role="button" disabled={acting.has('device')}
      onPress={() => props.deviceAction(commands[action.kind])} style={frame}><Text style={label}>{action.label}</Text></Pressable>)}</>
  if (node.kind === 'search') return <SearchField node={node} style={[frame, label, { minWidth: 0 }]} action={props.search} />
  if (node.kind === 'toggle') {
    if (node.binding !== 'suggested_replies' || !props.suggestedReplies) throw new Error('This screen needs its suggested replies preference')
    return <SuggestedReplies node={node} style={frame} label={label} preference={props.suggestedReplies} ink={props.ink} />
  }
  if (node.kind === 'divider') return <View {...aria} style={[frame, { borderBottomWidth: s.border_width ?? 1, borderColor: ink.border }]} />
  if (node.kind === 'spacer') return <View {...aria} style={[frame, { flexGrow: 1 }]} />
  if (node.kind === 'image') {
    const picture = <Image {...aria} accessible={Boolean(node.accessibility_label)}
      source={{ uri: new URL(node.url!, props.origin).href }} resizeMode={s.image_fit} onLoad={() => setDrawnImage(node.url)} style={{
        width: frame.width, height: frame.height, aspectRatio: frame.aspectRatio, borderRadius: s.radius,
        position: frame.position, right: frame.right, bottom: frame.bottom, top: frame.top, borderWidth: frame.borderWidth, borderColor: frame.borderColor,
        ...(node.children?.length ? { position: 'absolute', top: 0, left: 0 } as const : {}),
      }} />
    // An image's children stand in for it until it has drawn, as a photo's initial in the inbox; once drawn the image is shown alone, so a transparent one shows nothing through it.
    return node.children?.length ? <View style={frame}>{drawnImage === node.url ? null : node.children.map(child => renderChild(child))}{picture}</View> : picture
  }
  // Beside a long line an icon keeps its size.
  const glyph = () => <View style={{ flexShrink: 0 }}><Picture name={node.icon} size={s.width ?? s.font_size ?? 20} color={label.color as string} required /></View>
  // A pending action's check turns to a spinner of the same size, as Vue's card.
  if (node.kind === 'icon') {
    if (node.action) return <Pressable {...aria} ref={props.searchTrigger?.ref} aria-expanded={props.searchTrigger?.expanded} role="button" disabled={busy} onPress={() => props.action(node.action!, node, item)}
      style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
      {busy ? <ActivityIndicator color={label.color as string} /> : glyph()}
    </Pressable>
    return props.pending ? <ActivityIndicator accessibilityLabel={node.accessibility_label} size={s.width ?? s.font_size ?? 20} color={label.color as string} /> : glyph()
  }
  if (node.kind === 'preview') {
    const viewport = s.preview_viewport_width
    if (!viewport || !s.image_ratio) throw new Error('The website preview requires a viewport width and aspect ratio')
    const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)
    const preview = <View pointerEvents="none" style={width > 0 ? {
      position: 'absolute', top: 0, left: 0, width: viewport, height: viewport / s.image_ratio,
      transformOrigin: 'top left', transform: [{ scale: width / viewport }],
    } : { width: '100%', height: '100%' }}>
      <WebsitePreview embeddingOrigin={props.embeddingOrigin ?? props.origin} url={new URL(node.url!, props.origin).href} label={node.accessibility_label} />
    </View>
    const previewStyle = [frame, { overflow: 'hidden' } as const]
    if (node.action) return <Pressable {...aria} role="link" onLayout={onLayout} style={previewStyle} onPress={() => props.action(node.action!, node, item)}>
      <View pointerEvents="none" style={{ flex: 1 }}>{preview}</View>
    </Pressable>
    return <View {...aria} style={previewStyle} onLayout={onLayout} pointerEvents="none">{preview}</View>
  }
  if (grid) return <View {...aria} {...grid.grid} style={[frame, { flexDirection: 'row', flexWrap: 'wrap' }]}>
    {node.children?.map(child => <View key={child.id} {...grid.cell}>{renderChild(child)}</View>)}</View>
  if (node.kind === 'grid') {
    const gap = s.gap ?? 0
    const availableWidth = Math.max(0, width - 2 * ((s.padding_x ?? 0) + (s.border_width ?? 0)))
    const columns = !availableWidth || availableWidth < (s.single_column_below ?? 0) ? 1
      : Math.max(1, Math.floor((availableWidth + gap) / ((s.min_column_width ?? availableWidth) + gap)))
    const cellWidth = columns === 1 ? availableWidth : Math.min(s.max_column_width ?? availableWidth, (availableWidth - (columns - 1) * gap) / columns)
    return <View {...aria} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[frame, { flexDirection: 'row', flexWrap: 'wrap' }]}>
      {node.children?.map(child => <View key={child.id} style={{ width: cellWidth || '100%' }}>{renderChild(child)}</View>)}</View>
  }
  const layout = [frame, { flexDirection: node.kind === 'row' ? 'row' : 'column' } as const]
  const menu = node.role === 'listitem' && !node.action ? node.children?.find(child => child.kind === 'menu') : undefined
  const quick = menu?.options?.[0]
  const other = menu?.options?.[1]
  if (menu && quick?.action.kind === 'submit') return <RowGestures label={menu.accessibility_label} primary={quick} ink={ink} busy={busy || acting.has(menu.id)}
    run={() => props.action(quick.action, menu, item)}
    alternate={other?.action.kind === 'submit' ? { label: other.label, icon: other.icon, run: () => props.action(other.action, menu, item) } : undefined}>{rowMenu =>
      <View {...aria} style={frame}><View style={{ width: '100%', flexDirection: 'row', alignItems: frame.alignItems, gap: frame.gap }}>
        {node.children?.map(child => renderChild(child, rowMenu))}
      </View>{note(failure)}</View>}
  </RowGestures>
  const renderTextPart = (part: DashboardLayoutNode) => {
    const style = textStyle(part.style ? styles[part.style]! : s, ink, at)
    const action = part.action
    if (!action) return <Text key={part.id} testID={part.id} style={style}>{part.text}</Text>
    const link = action.kind === 'route' && action.presentation !== 'dialog' && !action.draft
    const activate = () => props.action(action, part, item)
    const anchor = Platform.OS === 'web' && link ? {
      href: action.to,
      onClick(event: React.MouseEvent) {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        event.stopPropagation()
        activate()
      },
    } : undefined
    return <Text key={part.id} testID={part.id} {...anchor} accessibilityLabel={part.accessibility_label} accessibilityRole={link ? 'link' : 'button'}
      style={{ ...style, textDecorationLine: 'underline' }} onPress={activate}>{part.text}</Text>
  }
  const words = node.kind !== 'text' ? null : node.binding === 'device_detail' ? detail : node.binding === 'device_error' ? undefined
    : node.insertions ? <InsertionText text={node.text ?? ''} insertions={node.insertions} ink={ink} />
      : node.children?.some(part => part.action) ? node.children.map(renderTextPart)
      : [node.local_timestamp ? messageTimes(Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(), node.local_timestamp.locale, node.local_timestamp.words).list(new Date(node.local_timestamp.at)) : node.text,
        ...(node.children?.map(renderTextPart) ?? [])]
  const children = node.kind === 'text'
    ? <Text numberOfLines={s.max_lines} style={label}>{words}</Text>
    : node.children?.map(child => renderChild(child))
  // A row's menu runs its choice as that row's own action: the menu's icon spins, and a failure is said on the row.
  if (node.kind === 'menu') return <ActionDisclosure node={node} frame={frame} ink={ink} busy={busy} menuRef={props.rowMenu?.open} compact={props.rowMenu?.compact} action={value => props.action(value, node, item)}>{node.icon && !node.children?.length
    ? busy ? <ActivityIndicator accessibilityLabel={node.accessibility_label} size={s.width ?? s.font_size ?? 20} color={label.color as string} /> : glyph() : children}</ActionDisclosure>
  if (node.action) {
    const action = node.action
    const link = action.kind === 'route' && action.presentation !== 'dialog'
    // On web a link is a real anchor, so open-in-new-tab and middle-click work; a plain click still navigates through the host.
    // A composed draft needs the host's in-app handoff, which an anchor opened by the browser cannot make.
    const target = link ? new URL(action.to, props.origin) : undefined
    const anchor = Platform.OS === 'web' && target && action.kind === 'route' && !action.draft ? { href: target.origin === props.origin ? target.pathname + target.search : target.href } : undefined
    // A listitem that opens a route keeps its list role on the item and carries the link inside it, so a screen reader announces both;
    // the item draws the box and the link inside it lays out the item's children.
    const nested = link && node.role === 'listitem'
    const opensHereLink = !chip && target && props.here !== undefined && (() => { const path = target.pathname; return props.here === path || props.here!.startsWith(path + '/') })()
    // Only the chosen tab is in the Tab order; the arrow keys move between tabs, as Vue's range toggle.
    const roving = node.role === 'tab' && Platform.OS === 'web' ? { tabIndex: node.selected ? 0 : -1 } as object : undefined
    const rowMenu = link ? props.rowMenu : undefined
    const focusRow = () => control.current?.focus()
    const gestures = rowMenu ? {
      accessibilityActions: [{ name: 'activateMenu', label: rowMenu.label }],
      onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => {
        if (event.nativeEvent.actionName === 'activateMenu') rowMenu.open.current?.(focusRow)
      },
      // React Native Web Pressable treats a held mouse button as a long press too. Only touch takes that path here.
      onLongPress: Platform.OS !== 'web' || rowMenu.touch ? () => rowMenu.hold(focusRow) : undefined,
      ...(Platform.OS === 'web' ? {
        'aria-haspopup': 'menu' as const,
        onKeyDown: (event: Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]) => {
          const { key, shiftKey } = event.nativeEvent
          if (key !== 'ContextMenu' && !(shiftKey && key === 'F10')) return
          event.preventDefault()
          rowMenu.open.current?.(focusRow)
        },
        onContextMenu: (event: React.MouseEvent) => {
        if (event.defaultPrevented) return
        event.preventDefault()
        rowMenu.open.current?.(focusRow)
      } } : {}),
    } : undefined
    const pressable = <Pressable ref={roving || rowMenu ? control : undefined} {...(nested ? { testID: node.id, accessibilityLabel: node.accessibility_label } : aria)} aria-current={opensHereLink ? 'page' : undefined} {...anchor} {...roving} {...gestures} onLayout={chip && chosenChip} role={action.kind === 'route' && action.draft ? 'button' : nested ? 'link' : node.role ?? (link ? 'link' : 'button')} disabled={busy}
      style={nested ? { flexDirection: layout[1].flexDirection, alignSelf: 'stretch', alignItems: frame.alignItems, justifyContent: frame.justifyContent, gap: frame.gap } : layout} onPress={event => { if (anchor) (event as { preventDefault?(): void }).preventDefault?.(); props.action(action, node, item) }}>{children}</Pressable>
    return nested ? <View role="listitem" style={frame}>{pressable}{note(failure)}</View> : pressable
  }
  if (node.kind === 'text') {
    return <Text {...aria} numberOfLines={s.max_lines} style={[frame, label]}>
      {words}
    </Text>
  }
  // The arrow keys, Home and End move between a tablist's tabs, as Vue's range toggle; only the chosen tab is in the Tab order.
  const keys = node.role === 'tablist' && Platform.OS === 'web' ? { onKeyDown: (event: Parameters<NonNullable<React.ComponentProps<typeof View>['onKeyDown']>>[0]) => {
    const tabs = (node.children ?? []).filter(child => child.role === 'tab' && child.action)
    const at = tabs.findIndex(tab => tab.selected)
    const to = ({ ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: tabs.length - 1 } as Record<string, number>)[event.nativeEvent.key]
    if (to === undefined || !tabs.length) return
    event.preventDefault()
    const next = (to + tabs.length) % tabs.length
    if (next === at) return
    keyedTab = tabs[next]!.id
    props.action(tabs[next]!.action!, tabs[next]!, item)
  } } : undefined
  // A row of nothing but chips is one line that scrolls sideways, never a second line.
  const chips = node.kind === 'row' && node.children?.length && node.children.every(child => child.kind === 'text' && child.action && child.selected !== undefined)
  if (chips) return <ChipRow {...aria} {...keys} gap={frame.gap as number | undefined} style={{ width: frame.width, maxWidth: frame.maxWidth }}>{children}</ChipRow>
  // On the web the scrollbar stays, so a mouse without a sideways wheel can still reach what overflows; a touch screen swipes.
  if (s.scroll_x) return <ScrollView {...aria} {...keys} horizontal showsHorizontalScrollIndicator={Platform.OS === 'web'} style={{ flexGrow: 0, width: frame.width, maxWidth: frame.maxWidth }}
    contentContainerStyle={[frame, { flexDirection: 'row', width: undefined }]}>{children}</ScrollView>
  // A failed change stays under its item's content; a row's content keeps its row above it.
  if (failure) return <View {...aria} {...keys} style={[frame, { flexDirection: 'column' }]}>
    {node.kind === 'row' ? <View style={{ flexDirection: 'row', alignItems: frame.alignItems, justifyContent: frame.justifyContent, gap: frame.gap }}>{children}</View> : children}{note(failure)}</View>
  const closeSearch = searchExpanded ? searchToggle?.action : undefined
  // React Native Web stops TextInput key events from bubbling to the row.
  const searchKeys = searchToggle && closeSearch ? { onKeyDownCapture: (event: Parameters<NonNullable<React.ComponentProps<typeof View>['onKeyDownCapture']>>[0]) => {
    const { nativeEvent } = event
    if (nativeEvent.key !== 'Escape' || ('isComposing' in nativeEvent && nativeEvent.isComposing)) return
    event.preventDefault()
    event.stopPropagation()
    control.current?.focus()
    props.action(closeSearch, searchToggle, item)
  } } : undefined
  return <View {...aria} {...keys} {...searchKeys} style={layout}>{children}</View>

  function note(said: ItemFailure | undefined) {
    if (!said) return null
    return <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingTop: 8 }}>
      <View style={{ flex: 1, gap: 2 }}><Text style={{ color: ink.accent, fontWeight: '600' }}>{said.title}</Text><Text style={{ color: ink.text }}>{said.detail}</Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel={said.dismiss} onPress={() => props.dismissFailure(node.id)}><Text style={{ color: ink.secondary, fontSize: 18 }}>×</Text></Pressable>
    </View>
  }
}

/** A touch gesture reveals the action in its direction. Mouse and keyboard use the same row menu. */
function RowGestures({ label, primary, ink, busy, run, alternate, children }: { label: string | undefined; primary: { icon: string; label: string }; ink: DashboardPresentation['light']; busy: boolean; run(): void; alternate?: { icon: string; label: string; run(): void }; children(menu: RowMenu): React.ReactNode }) {
  const compact = !useBreakpoints().md
  const [touchPress, setTouchPress] = useState(false)
  const [offset, setOffset] = useState(0)
  const distance = useRef(0)
  const menu = useRef<OpenMenu>(null)
  const held = useRef<(() => void) | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)
  const action = offset < 0 ? alternate : primary
  const touch = (event: { nativeEvent: { touches?: ArrayLike<{ pageX: number; pageY: number }> } }) => event.nativeEvent.touches?.[0]
  const reset = () => { held.current = null; start.current = null; distance.current = 0; setOffset(0) }
  return <View style={{ position: 'relative', overflow: 'hidden', borderRadius: 12, ...Platform.OS === 'web' && { touchAction: 'pan-y' } }}
    {...(Platform.OS === 'web' ? { onPointerDown: (event: { nativeEvent: { pointerType: string } }) => setTouchPress(event.nativeEvent.pointerType === 'touch') } : {})}
    onTouchStart={event => { const at = touch(event); start.current = at ? { x: at.pageX, y: at.pageY } : null; held.current = null; swiped.current = false }}
    onTouchMove={event => {
      const at = touch(event)
      if (!start.current || !at) return
      const dx = at.pageX - start.current.x, dy = Math.abs(at.pageY - start.current.y)
      if (Math.abs(dx) > 12 || dy > 12) held.current = null
      distance.current = Math.abs(dx) > dy && (dx > 12 || dx < -12 && alternate) ? Math.max(-180, Math.min(dx, 180)) : 0
      if (distance.current) swiped.current = true
      setOffset(distance.current)
    }}
    onTouchEnd={() => {
      const focus = held.current
      if (focus && !swiped.current && !busy) {
        swiped.current = true
        requestAnimationFrame(() => menu.current?.(focus))
      } else if (!busy && distance.current >= 88) run()
      else if (!busy && distance.current <= -88) alternate?.run()
      reset()
    }}
    onTouchCancel={reset}
    onClickCapture={(event: { stopPropagation(): void; preventDefault(): void }) => { if (swiped.current) { event.stopPropagation(); event.preventDefault(); swiped.current = false } }}>
    {offset !== 0 && action ? <View aria-hidden style={{ position: 'absolute', top: 0, bottom: 0,
      ...offset < 0 ? { right: 0 } : { left: 0 }, width: Math.abs(offset), alignItems: offset < 0 ? 'flex-end' : 'flex-start',
      justifyContent: 'center', backgroundColor: ink.accent, borderRadius: 12, overflow: 'hidden' }}>
      <View style={{ width: Math.max(88, Math.abs(offset)), alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3, gap: 2 }}>
        <Picture name={action.icon} size={19} color={ink.on_accent} />
        <Text style={{ color: ink.on_accent, fontSize: 12, textAlign: 'center' }}>{action.label}</Text>
      </View>
    </View> : null}
    <View style={offset ? { transform: [{ translateX: offset }] } : undefined}>{children({ open: menu, hold: focus => { held.current = focus }, label, touch: touchPress, compact })}</View>
  </View>
}

/**
 * A button that opens its choices under its end, as Vue's dropdown: each with its icon, in the shared menu. The menu floats in its own layer, over
 * whatever the document draws after the button, and a press outside it, Escape or the device's back closes it.
 */
function ActionDisclosure({ node, frame, ink, action, busy, menuRef, compact, children }: Pick<Props, 'node' | 'ink'> & {
  frame: ViewStyle; busy: boolean; action(value: DashboardLayoutAction): void; menuRef?: React.Ref<OpenMenu>; compact?: boolean; children: React.ReactNode
}) {
  const [at, setAt] = useState<{ x: number; y: number; width: number; height: number }>()
  const [height, setHeight] = useState(0)
  const [focused, setFocused] = useState(false)
  const screen = useWindowDimensions()
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null)
  const opener = useRef<() => void>(undefined)
  const options = node.options ?? []
  const focusTrigger = () => trigger.current?.focus()
  function reveal(focus = focusTrigger) {
    if (busy) return
    trigger.current?.measureInWindow((x, y, width, height) => {
      opener.current = focus
      focus()
      setAt({ x, y, width, height })
    })
  }
  useImperativeHandle(menuRef, () => reveal)
  function dismiss() {
    setAt(undefined)
    setHeight(0)
    opener.current?.()
    opener.current = undefined
  }
  // A choice that opens a page is a link; one that opens a sheet or sends something stays a button.
  const choices = options.map((option, index) => ({ id: String(index), label: option.label, icon: option.icon,
    to: option.action.kind === 'route' && option.action.presentation === 'page' ? option.action.to : undefined }))
  return <>
    <Pressable ref={trigger} testID={node.id} accessibilityLabel={node.accessibility_label} role="button" aria-haspopup="menu"
      aria-expanded={Boolean(at)} disabled={busy}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={compact ? [frame, { position: 'absolute', right: 0, opacity: focused || busy ? 1 : 0, backgroundColor: ink.background }] : frame}
      pointerEvents={compact && !focused && !busy ? 'none' : 'auto'}
      onPress={() => reveal()}>{children}</Pressable>
    <Modal visible={Boolean(at)} transparent animationType="none" onRequestClose={dismiss}>{at ? <>
      <Pressable accessible={false} onPress={dismiss} style={StyleSheet.absoluteFill} />
      {/* Below the button where the choices fit, else above it; drawn once its height is known, so it never shows where it will not stay. */}
      <View style={{ position: 'absolute', left: Math.max(8, Math.min(at.x + at.width - 240, screen.width - 248)), width: 240, opacity: height ? 1 : 0,
        top: !height || at.y + at.height + 4 + height <= screen.height - 8 ? at.y + at.height + 4 : Math.max(8, at.y - 4 - height) }}>
        <MenuPopover ink={ink} choices={choices} testID={node.id} top={0} onLayout={event => setHeight(event.nativeEvent.layout.height)} choose={choice => { dismiss(); action(options[Number(choice.id)]!.action) }} />
      </View>
    </> : null}</Modal>
  </>
}

/** A search field that replaces the screen's route with its query as the reader types. */
function SearchField({ node, style, action }: Pick<Props, 'node'> & { action: Props['search']; style: React.ComponentProps<typeof TextInput>['style'] }) {
  if (node.action?.kind !== 'route' || !node.input_key) throw new Error('Missing search action')
  const target: Extract<DashboardLayoutAction, { kind: 'route' }> = node.action
  const key = node.input_key
  function search(value: string, immediate = false) {
    action(target, key, value, immediate)
  }
  return <TextInput testID={node.id} accessibilityLabel={node.accessibility_label} placeholder={node.accessibility_label} defaultValue={node.text}
    autoFocus inputMode="search" enterKeyHint="search" style={style} onChangeText={value => search(value)} onSubmitEditing={event => search(event.nativeEvent.text, true)} />
}

function SuggestedReplies({ node, style, label, preference, ink }: Pick<Props, 'node'> & { style: ViewStyle; label: TextStyle; preference: NonNullable<Props['suggestedReplies']>; ink: Ink }) {
  const [on, setOn] = useState(preference.read)
  const [failure, setFailure] = useState<{ cause: unknown }>()
  if (failure) throw failure.cause
  const change = (value: boolean) => {
    try { preference.write(value) } catch (cause) {
      setFailure({ cause })
      return
    }
    setOn(value)
  }
  return <View style={[style, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
    <Text style={label}>{node.text}</Text>
    <Toggle testID={node.id} label={node.accessibility_label!} value={on} setValue={change} ink={ink} />
  </View>
}
