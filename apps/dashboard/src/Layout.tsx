import React, { useState } from 'react'
import { Image, Pressable, Text, View, type LayoutChangeEvent, type TextStyle, type ViewStyle, type AccessibilityRole } from 'react-native'
import { Plus, ChevronRight, CircleCheck } from './Glyphs'
import type { DashboardLayoutAction, DashboardLayoutNode, DashboardLayoutStyle, DashboardLayout } from '../../../shared/dashboard-layout'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import type { NotificationSheet } from '../../../shared/today-screen'
import type { DeviceSnapshot, DeviceCommand } from './host'
import { fontStyle } from './fonts'
import { WebsitePreview } from './WebsitePreview'

type Ink = DashboardPresentation['light'] & { error: string }
interface Props {
  node: DashboardLayoutNode
  styles: DashboardLayout['styles']
  ink: Ink
  origin: string
  deviceStates?: NotificationSheet['states']
  device?: DeviceSnapshot
  busy: boolean
  action(value: DashboardLayoutAction): void
  deviceAction(value: DeviceCommand): void
}
const commands = {
  enable: 'enableNotifications', retry_enable: 'enableNotifications', disable: 'disableNotifications',
  retry_disable: 'disableNotifications', retry_check: 'notificationState', open_system_settings: 'openSettings',
} as const
const icons = { 'i-lucide-plus': Plus, 'i-lucide-chevron-right': ChevronRight, 'i-lucide-circle-check': CircleCheck }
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
export function Layout(props: Props) {
  const { node, styles, ink, device, deviceStates, busy } = props
  const [width, setWidth] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const s = node.style ? styles[node.style] : {}
  if (!s) throw new Error('Missing dashboard style ' + node.style)
  const frame = nativeStyle(s, ink)
  const label = textStyle(s, ink)
  const current = device && deviceStates?.[device.status]
  const detail = current?.show_offer_detail ? current.detail : undefined
  if (node.condition === 'device_detail' && !detail) return null
  if (node.condition === 'device_error' && !device?.error) return null

  const renderChild = (child: DashboardLayoutNode) => <Layout key={child.id} {...props} node={child} />
  const role = node.role === 'heading' ? 'header' : node.role as AccessibilityRole | undefined
  const aria = { testID: node.id, accessibilityLabel: node.accessibility_label, accessibilityRole: role,
    'aria-selected': node.selected, accessibilityState: node.selected === undefined ? undefined : { selected: node.selected } }

  if (node.binding === 'device_actions') return <>{current?.actions.map(action =>
    <Pressable key={action.kind} testID={node.id} accessibilityRole="button" disabled={busy}
      onPress={() => props.deviceAction(commands[action.kind])} style={frame}><Text style={label}>{action.label}</Text></Pressable>)}</>
  if (node.kind === 'image') return <Image {...aria} accessible={Boolean(node.accessibility_label)}
    source={{ uri: new URL(node.url!, props.origin).href }} resizeMode={s.image_fit} style={{
      width: frame.width, height: frame.height, aspectRatio: frame.aspectRatio, borderRadius: s.radius,
    }} />
  if (node.kind === 'icon') {
    const Icon = icons[node.icon as keyof typeof icons]
    if (!Icon) throw new Error('Unrecognized dashboard icon ' + node.icon)
    return <Icon size={s.width} color={label.color as string} />
  }
  if (node.kind === 'preview') {
    const viewport = s.preview_viewport_width
    if (!viewport || !s.image_ratio) throw new Error('The website preview requires a viewport width and aspect ratio')
    const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)
    const preview = <View pointerEvents="none" style={width > 0 ? {
      position: 'absolute', top: 0, left: 0, width: viewport, height: viewport / s.image_ratio,
      transformOrigin: 'top left', transform: [{ scale: width / viewport }],
    } : { width: '100%', height: '100%' }}>
      <WebsitePreview embeddingOrigin={props.origin} url={new URL(node.url!, props.origin).href} label={node.accessibility_label} />
    </View>
    const previewStyle = [frame, { overflow: 'hidden' } as const]
    if (node.action) return <Pressable {...aria} accessibilityRole="link" onLayout={onLayout} style={previewStyle} onPress={() => props.action(node.action!)}>
      <View pointerEvents="none" style={{ flex: 1 }}>{preview}</View>
    </Pressable>
    return <View {...aria} style={previewStyle} onLayout={onLayout} pointerEvents="none">{preview}</View>
  }
  if (node.kind === 'grid') {
    const gap = s.gap ?? 0
    const columns = width < (s.single_column_below ?? 0) ? 1 : Math.max(1, Math.floor((width + gap) / ((s.min_column_width ?? width) + gap)))
    const cellWidth = columns === 1 ? width : Math.min(s.max_column_width ?? width, (width - (columns - 1) * gap) / columns)
    return <View {...aria} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[frame, { flexDirection: 'row', flexWrap: 'wrap' }]}>
      {node.children?.map(child => <View key={child.id} style={{ width: cellWidth || '100%' }}>{renderChild(child)}</View>)}</View>
  }
  const children = node.kind === 'text'
    ? <Text style={label}>{node.binding === 'device_detail' ? detail : node.binding === 'device_error' ? device?.error : node.text}</Text>
    : node.children?.map(renderChild)
  const layout = [frame, { flexDirection: node.kind === 'row' ? 'row' : 'column' } as const]
  if (node.kind === 'menu') return <View style={{ alignItems: 'flex-end' }}>
    <Pressable {...aria} accessibilityRole="button" accessibilityState={{ expanded: menuOpen }}
      style={frame} onPress={() => setMenuOpen(value => !value)}>{children}</Pressable>
    {menuOpen && node.options?.map(option => <Pressable key={option.label} accessibilityRole="menuitem"
      onPress={() => { setMenuOpen(false); props.action(option.action) }} style={{ padding: 10, backgroundColor: ink.card }}>
      <Text style={{ color: ink.text }}>{option.label}</Text></Pressable>)}</View>
  if (node.action) return <Pressable {...aria} accessibilityRole={role ?? 'button'} disabled={busy}
    style={layout} onPress={() => props.action(node.action!)}>{children}</Pressable>
  if (node.kind === 'text') return <Text {...aria} style={[frame, label]}>{node.binding === 'device_detail' ? detail : node.binding === 'device_error' ? device?.error : node.text}</Text>
  return <View {...aria} style={layout}>{children}</View>
}
