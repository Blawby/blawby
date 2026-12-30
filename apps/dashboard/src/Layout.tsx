import React, { useLayoutEffect, useRef, useState } from 'react'
import { Image, Platform, Pressable, ScrollView, Switch, Text, TextInput, View, type LayoutChangeEvent, type TextStyle, type ViewStyle } from 'react-native'
import { Archive, ArrowLeft, BedDouble, CalendarCheck, ChevronRight, CircleCheck, Ellipsis, House, ListPlus, MailOpen, MailPlus, Plus, Search, Settings, SquarePen } from './Glyphs'
import type { DashboardLayoutAction, DashboardLayoutNode, DashboardLayoutStyle, DashboardLayout } from '../../../shared/dashboard-layout'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import type { NotificationSheet } from '../../../shared/today-screen'
import type { DashboardHost, DeviceSnapshot, DeviceCommand } from './host'
import { fontStyle } from './fonts'
import { WebsitePreview } from './WebsitePreview'

type Ink = DashboardPresentation['light'] & { error: string }
interface Props {
  node: DashboardLayoutNode
  styles: DashboardLayout['styles']
  ink: Ink
  origin: string
  embeddingOrigin?: string
  deviceStates?: NotificationSheet['states']
  device?: DeviceSnapshot
  busy: boolean
  suggestedReplies?: DashboardHost['suggestedReplies']
  action(value: DashboardLayoutAction, keepsSearch?: boolean): void
  search(node: DashboardLayoutNode, value: string, mode: 'edit' | 'submit'): void
  expandedSearch?: string
  deviceAction(value: DeviceCommand): void
}
const commands = {
  enable: 'enableNotifications', retry_enable: 'enableNotifications', disable: 'disableNotifications',
  retry_disable: 'disableNotifications', retry_check: 'notificationState', open_system_settings: 'openSettings',
} as const
const icons = {
  'i-lucide-plus': Plus, 'i-lucide-chevron-right': ChevronRight, 'i-lucide-circle-check': CircleCheck, 'i-lucide-search': Search,
  'i-lucide-settings': Settings, 'i-lucide-square-pen': SquarePen, 'i-lucide-ellipsis': Ellipsis, 'i-lucide-archive': Archive,
  'i-lucide-mail-open': MailOpen, 'i-lucide-mail-plus': MailPlus, 'i-lucide-house': House, 'i-lucide-bed-double': BedDouble,
  'i-lucide-calendar-check': CalendarCheck, 'i-lucide-list-plus': ListPlus, 'i-lucide-arrow-left': ArrowLeft,
}
const aligned = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', between: 'space-between' } as const

function nativeStyle(s: DashboardLayoutStyle, ink: Ink): ViewStyle {
  return {
    gap: s.gap, paddingHorizontal: s.padding_x, paddingVertical: s.padding_y, minHeight: s.min_height,
    alignItems: s.align && aligned[s.align], justifyContent: s.justify && aligned[s.justify],
    flexGrow: s.grow ? 1 : undefined, flexShrink: s.grow ? 1 : undefined,
    flexWrap: s.wrap ? 'wrap' : undefined, width: s.fill_width ? '100%' : s.width, maxWidth: s.max_width,
    height: s.height, aspectRatio: s.image_ratio, borderRadius: s.radius, borderWidth: s.border_width,
    borderColor: s.border_color && ink[s.border_color], backgroundColor: s.background && ink[s.background],
    ...(s.shadow && { boxShadow: [{ offsetX: 0, offsetY: s.shadow.offset_y, blurRadius: s.shadow.blur, color: 'rgba(0,0,0,' + s.shadow.opacity + ')' }] }),
  }
}
function textStyle(s: DashboardLayoutStyle, ink: Ink): TextStyle {
  return {
    color: s.foreground ? ink[s.foreground] : ink.text, ...fontStyle(s.font_family, s.font_weight), fontSize: s.font_size, lineHeight: s.line_height,
    textAlign: s.text_align === 'start' ? 'auto' : s.text_align === 'end' ? 'right' : s.text_align,
  }
}
// A filtered URL can open with its selected tab beyond the first screenful.
function revealTab(tab: React.ComponentRef<typeof Pressable> | null) {
  if (tab instanceof HTMLElement) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function Layout(props: Props) {
  const { node, styles, ink, device, deviceStates, busy } = props
  const [width, setWidth] = useState(0)
  const s = node.style ? styles[node.style] : {}
  if (!s) throw new Error('Missing dashboard style ' + node.style)
  const frame = nativeStyle(s, ink)
  const label = textStyle(s, ink)
  const current = device && deviceStates?.[device.status]
  const detail = current?.show_offer_detail ? current.detail : undefined
  if (node.condition === 'device_detail' && !detail) return null
  if (node.condition === 'device_error' && !device?.error) return null

  const searchField = node.children?.find(child => child.kind === 'search')
  const searchToggle = searchField && node.children?.flatMap(child => child.children ?? [])
    .find(child => child.id === searchField.id + '-toggle')
  const renderChild = (child: DashboardLayoutNode) => <Layout key={child.id} {...props} node={child}
    expandedSearch={searchToggle?.id ?? props.expandedSearch} />
  const aria = { testID: node.id, accessibilityLabel: node.accessibility_label, role: node.role,
    ...(Platform.OS === 'web' ? {
      'aria-selected': node.role === 'tab' ? node.selected : undefined,
      'aria-current': node.role !== 'tab' && node.selected ? true : undefined,
    } : { accessibilityState: node.selected === undefined ? undefined : { selected: node.selected } }) }

  if (node.binding === 'device_actions') return <>{current?.actions.map(action =>
    <Pressable key={action.kind} testID={node.id} role="button" disabled={busy}
      onPress={() => props.deviceAction(commands[action.kind])} style={frame}><Text style={label}>{action.label}</Text></Pressable>)}</>
  if (node.kind === 'search') return <SearchField node={node} style={[frame, label]} search={props.search} />
  if (node.kind === 'scroll_row') {
    const { width, maxWidth, flexGrow, flexShrink, ...content } = frame
    return <ScrollView {...aria} horizontal directionalLockEnabled nestedScrollEnabled keyboardShouldPersistTaps="handled"
      style={{ width, maxWidth, minWidth: 0, flexGrow: flexGrow ?? 0, flexShrink }} contentContainerStyle={content}>
      {node.children?.map(renderChild)}
    </ScrollView>
  }
  if (node.kind === 'toggle') {
    if (node.binding !== 'suggested_replies' || !props.suggestedReplies) throw new Error('This screen needs its suggested replies preference')
    return <SuggestedReplies node={node} style={frame} label={label} preference={props.suggestedReplies} />
  }
  if (node.kind === 'divider') return <View {...aria} style={[frame, { borderBottomWidth: s.border_width ?? 1, borderColor: ink.border }]} />
  if (node.kind === 'spacer') return <View {...aria} style={[frame, { flexGrow: 1 }]} />
  if (node.kind === 'image') return <Image {...aria} accessible={Boolean(node.accessibility_label)}
    source={{ uri: new URL(node.url!, props.origin).href }} resizeMode={s.image_fit} style={{
      width: frame.width, height: frame.height, aspectRatio: frame.aspectRatio, borderRadius: s.radius,
    }} />
  const glyph = () => {
    const Icon = icons[node.icon as keyof typeof icons]
    if (!Icon) throw new Error('Unrecognized dashboard icon ' + node.icon)
    return <Icon size={s.font_size ?? s.width ?? 20} color={label.color as string} />
  }
  if (node.kind === 'icon' && !node.action) return glyph()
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
    if (node.action) return <Pressable {...aria} role="link" onLayout={onLayout} style={previewStyle} onPress={() => props.action(node.action!)}>
      <View pointerEvents="none" style={{ flex: 1 }}>{preview}</View>
    </Pressable>
    return <View {...aria} style={previewStyle} onLayout={onLayout} pointerEvents="none">{preview}</View>
  }
  if (node.kind === 'grid') {
    const gap = s.gap ?? 0
    const availableWidth = Math.max(0, width - 2 * ((s.padding_x ?? 0) + (s.border_width ?? 0)))
    const columns = !availableWidth || availableWidth < (s.single_column_below ?? 0) ? 1
      : Math.max(1, Math.floor((availableWidth + gap) / ((s.min_column_width ?? availableWidth) + gap)))
    const cellWidth = columns === 1 ? availableWidth : Math.min(s.max_column_width ?? availableWidth, (availableWidth - (columns - 1) * gap) / columns)
    return <View {...aria} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[frame, { flexDirection: 'row', flexWrap: 'wrap' }]}>
      {node.children?.map(child => <View key={child.id} style={{ width: cellWidth || '100%' }}>{renderChild(child)}</View>)}</View>
  }
  // The count heading stays a row in the document so released dashboards can press each count.
  if (Platform.OS === 'web' && node.style === 'count_heading') {
    const renderTextPart = (part: DashboardLayoutNode) => {
      const action = part.action
      if (!action) return <Text key={part.id} testID={part.id}>{part.text}</Text>
      if (action.kind !== 'route') throw new Error('A count heading link needs a route action')
      const anchor = {
        href: busy ? undefined : action.to,
        tabIndex: busy ? -1 : 0,
        onClick(event: React.MouseEvent) {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          event.stopPropagation()
          if (!busy) props.action(action)
        },
      }
      return <Text key={part.id} testID={part.id} {...anchor} role="link" accessibilityLabel={part.accessibility_label}
        aria-disabled={busy} style={{ textDecorationLine: 'underline' }}>{part.text}</Text>
    }
    return <Text {...aria} style={[frame, label]}>{node.children!.map(renderTextPart)}</Text>
  }
  const children = node.kind === 'text'
    ? <Text style={label} numberOfLines={s.max_lines}>{node.binding === 'device_detail' ? detail : node.binding === 'device_error' ? device?.error : node.text}</Text>
    : node.kind === 'icon' ? glyph() : node.children?.map(renderChild)
  const layout = [frame, { flexDirection: node.kind === 'row' ? 'row' : 'column' } as const]
  if (node.kind === 'menu') return <ActionDisclosure node={node} frame={frame} ink={ink} action={props.action}>{node.icon && !node.children?.length ? glyph() : children}</ActionDisclosure>
  if (node.action) {
    const action = node.action
    if (node.kind === 'icon' && node.id.endsWith('-search-toggle')) {
      return <SearchToggle node={node} busy={busy} style={frame} open={props.expandedSearch === node.id}
        toggle={() => props.action(action)}>{children}</SearchToggle>
    }
    const link = action.kind === 'route' && action.presentation !== 'dialog'
    // On web a link is a real anchor, so open-in-new-tab and middle-click work; a plain click still navigates through the host.
    const target = link ? new URL(action.to, props.origin) : undefined
    const anchor = Platform.OS === 'web' && target ? { href: target.origin === props.origin ? target.pathname + target.search : target.href } : undefined
    // A listitem that opens a route keeps its list role on the item and carries the link inside it, so a screen reader announces both.
    const nested = link && node.role === 'listitem'
    const keepsSearch = node.selected !== undefined || node.id === 'today-full-tasks'
    // The default All filter should leave the start of the Tasks strip in view.
    const pressable = <Pressable ref={Platform.OS === 'web' && node.role === 'tab' && node.selected && node.id !== 'tasks-kind-all' ? revealTab : undefined}
      {...(nested ? { testID: node.id, accessibilityLabel: node.accessibility_label } : aria)} {...anchor} role={nested ? 'link' : node.role ?? (link ? 'link' : 'button')} disabled={busy}
      style={nested ? { flexDirection: layout[1].flexDirection } : layout} onPress={event => { if (anchor) (event as { preventDefault?(): void }).preventDefault?.(); void props.action(action, keepsSearch) }}>{children}</Pressable>
    return nested ? <View role="listitem" style={frame}>{pressable}</View> : pressable
  }
  if (node.kind === 'text') return <Text {...aria} style={[frame, label]} numberOfLines={s.max_lines}>{node.binding === 'device_detail' ? detail : node.binding === 'device_error' ? device?.error : node.text}</Text>
  // A row of filters stays on one line and scrolls sideways when it is wider than the screen.
  if (node.kind === 'row' && node.role === 'tablist') return <ScrollView {...aria} horizontal showsHorizontalScrollIndicator={false}
    style={{ flexGrow: 0, width: frame.width, maxWidth: '100%' }} contentContainerStyle={[frame, { flexDirection: 'row', flexWrap: 'nowrap', width: undefined }]}>{children}</ScrollView>
  const closeSearch = searchToggle?.action
  return <View {...aria} style={layout} {...(Platform.OS === 'web' && closeSearch && {
    onKeyDownCapture(event: Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]) {
      if (!busy && event.nativeEvent.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        props.action(closeSearch)
      }
    },
  })}>{children}</View>
}

function ActionDisclosure({ node, frame, ink, action, children }: Pick<Props, 'node' | 'ink' | 'action'> & {
  frame: ViewStyle; children: React.ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null)
  function dismiss() {
    setExpanded(false)
    trigger.current?.focus()
  }
  return <View style={{ alignItems: 'flex-end' }} onAccessibilityEscape={dismiss} {...(Platform.OS === 'web' && {
    onKeyDown(event: Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]) {
      if (expanded && event.nativeEvent.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    },
  })}>
    <Pressable ref={trigger} testID={node.id} accessibilityLabel={node.accessibility_label} role="button"
      accessibilityState={{ expanded }} style={frame} onPress={() => setExpanded(value => !value)}>{children}</Pressable>
    {expanded && node.options?.map(option => <Pressable key={option.label} role="button"
      onPress={() => { dismiss(); action(option.action) }} style={{ padding: 10, backgroundColor: ink.card }}>
      <Text style={{ color: ink.text }}>{option.label}</Text></Pressable>)}
  </View>
}

function SearchToggle({ node, style, busy, open, toggle, children }: Pick<Props, 'node' | 'busy'> & {
  style: ViewStyle; open: boolean; toggle(): void; children: React.ReactNode
}) {
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null)
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (busy) return
    if (wasOpen.current && !open) trigger.current?.focus()
    wasOpen.current = open
  }, [open, busy])
  return <Pressable ref={trigger} testID={node.id} role="button" disabled={busy} accessibilityLabel={node.accessibility_label}
    aria-expanded={open} style={style} onPress={toggle}>{children}</Pressable>
}

/** A search field that replaces the screen's route with its query as the reader types. */
function SearchField({ node, style, search }: Pick<Props, 'node' | 'search'> & { style: React.ComponentProps<typeof TextInput>['style'] }) {
  if (node.action?.kind !== 'route' || !node.input_key) throw new Error('Missing search action')
  return <TextInput testID={node.id} accessibilityLabel={node.accessibility_label} placeholder={node.accessibility_label} defaultValue={node.text}
    autoFocus inputMode="search" enterKeyHint="search" style={[{ minWidth: 0 }, style]} onChangeText={value => search(node, value, 'edit')}
    onSubmitEditing={event => search(node, event.nativeEvent.text, 'submit')} />
}

function SuggestedReplies({ node, style, label, preference }: Pick<Props, 'node'> & { style: ViewStyle; label: TextStyle; preference: NonNullable<Props['suggestedReplies']> }) {
  const [on, setOn] = useState(preference.read)
  return <View style={[style, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
    <Text style={label}>{node.text}</Text>
    <Switch testID={node.id} accessibilityLabel={node.accessibility_label} value={on} onValueChange={value => { preference.write(value); setOn(value) }} />
  </View>
}
