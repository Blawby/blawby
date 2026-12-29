import type { DashboardLayout, DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'
import { dashboardPresentation as p } from '~/shared/dashboard-presentation'

export const listToolbarStyles = {
  header: { fill_width: true, gap: p.gap, align: 'start', padding_x: p.card_padding, padding_y: p.gap },
  line: { fill_width: true, gap: p.gap, align: 'center' },
  filters: { fill_width: true, align: 'center', wrap: true, gap: p.gap / 2 },
  pushedTitle: { grow: true, foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: 16, line_height: 24, text_align: 'center', max_lines: 1 },
  searchIcon: { width: 22, height: 22, foreground: 'text' },
  search: { fill_width: true, min_height: 44, padding_x: 12, border_color: 'border', border_width: 1, radius: 22, foreground: 'text', font_family: 'Poppins', font_size: 15, font_weight: 400, line_height: 22 },
} satisfies DashboardLayout['styles']

type Route = Extract<DashboardLayoutAction, { kind: 'route' }>

export function listSearch(id: string, label: string, closeLabel: string, action: Route, open?: { query: string; action: Route }): { toggle: DashboardLayoutNode; field?: DashboardLayoutNode } {
  return {
    toggle: { id: `${id}-toggle`, kind: 'icon', style: 'searchIcon', icon: 'i-lucide-search', symbol: 'magnifyingglass',
      accessibility_label: open ? closeLabel : label, input_key: 'q', action },
    field: open && { id, kind: 'search', style: 'search', accessibility_label: label, text: open.query, input_key: 'q', action: open.action },
  }
}
