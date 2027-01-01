import type { DashboardLayoutNode, DashboardLayoutStyle } from './dashboard-layout'
import { dashboardFilterChip, type DashboardPresentation } from './dashboard-presentation'
import { dashboardInkAtAlpha } from './dashboard-web-css'

type Ink = DashboardPresentation['light']
type LayoutInk = Ink & { error: string }
type Weight = '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900'
const aligned = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', between: 'space-between' } as const

/** The same document geometry is drawn by Expo and by the Worker before Expo starts. */
export function layoutBox(s: DashboardLayoutStyle, ink: LayoutInk) {
  return {
    gap: s.gap, paddingHorizontal: s.padding_x, paddingVertical: s.padding_y, minHeight: s.min_height,
    alignItems: s.align && aligned[s.align], justifyContent: s.justify && aligned[s.justify],
    flexGrow: s.grow ? 1 : undefined, flexShrink: s.grow === false ? 0 : s.grow || s.shrink ? 1 : undefined,
    flexWrap: s.wrap ? 'wrap' as const : undefined, width: s.fill_width ? '100%' as const : s.width, maxWidth: s.max_width,
    height: s.height, aspectRatio: s.image_ratio, borderRadius: s.radius, borderWidth: s.border_width,
    borderColor: s.border_color && ink[s.border_color], backgroundColor: s.background && ink[s.background],
    ...(s.overlay && { position: 'absolute' as const, right: -4, ...(s.overlay === 'bottom_end' ? { bottom: -4 } : { top: -4 }) }),
    ...(s.shadow && { boxShadow: [{ offsetX: 0, offsetY: s.shadow.offset_y, blurRadius: s.shadow.blur, color: dashboardInkAtAlpha(ink.shadow, s.shadow.opacity) }] }),
  }
}

export function layoutLabel(s: DashboardLayoutStyle, ink: LayoutInk) {
  const weight = s.font_family === 'Poppins' && s.font_weight === 700 ? 600 : s.font_weight
  return {
    color: s.foreground ? ink[s.foreground] : ink.text, fontFamily: s.font_family,
    fontWeight: weight === undefined ? undefined : String(weight) as Weight,
    fontSize: s.font_size, lineHeight: s.line_height,
    textAlign: s.text_align === 'start' ? 'auto' as const : s.text_align === 'end' ? 'right' as const : s.text_align,
  }
}

export function filterChipStyle(ink: Ink, selected: boolean, tinted = false) {
  const f = dashboardFilterChip
  return {
    box: { minHeight: f.min_height, paddingHorizontal: f.padding_x, borderRadius: f.radius, maxWidth: tinted ? '100%' as const : undefined,
      alignItems: 'center' as const, justifyContent: 'center' as const, backgroundColor: selected ? ink.text : tinted ? ink.today_fill : ink.border },
    label: { fontFamily: f.font_family, fontWeight: String(f.font_weight) as Weight, fontSize: f.font_size, lineHeight: f.line_height,
      color: selected ? ink.background : ink.text, textAlign: 'center' as const },
  }
}

export const layoutIsChip = (node: DashboardLayoutNode): node is DashboardLayoutNode & { selected: boolean } =>
  node.kind === 'text' && Boolean(node.action) && node.selected !== undefined
export const layoutScrollsChips = (node: DashboardLayoutNode, style: DashboardLayoutStyle) =>
  node.kind === 'row' && !!node.children?.length && (style.scroll_x ?? node.children.every(layoutIsChip))
export const layoutIconSize = (style: DashboardLayoutStyle) => style.width ?? style.font_size ?? 20
