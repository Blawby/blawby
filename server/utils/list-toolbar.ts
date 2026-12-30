import type { DashboardLayout, DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'

type Route = Extract<DashboardLayoutAction, { kind: 'route' }>

export const listToolbarStyles = {
  action: { foreground: 'text', min_height: 44, padding_x: 12, justify: 'center', align: 'center', radius: 22, border_width: 1, border_color: 'border', font_family: 'Poppins', font_weight: 600, font_size: 14, line_height: 20 },
  selected: { background: 'text', foreground: 'background', min_height: 44, padding_x: 12, justify: 'center', align: 'center', radius: 22, font_family: 'Poppins', font_weight: 600, font_size: 14, line_height: 20 },
  search: { fill_width: true, min_height: 44, padding_x: 12, border_color: 'border', border_width: 1, radius: 22, foreground: 'text', font_family: 'Poppins', font_size: 15, font_weight: 400, line_height: 22 },
} satisfies DashboardLayout['styles']

export function listSearch(id: string, { label, closeLabel, q, open, toggle, edit, iconStyle = 'icon' }: {
  label: string; closeLabel: string; q?: string; open: boolean; toggle: Route; edit: Route; iconStyle?: string
}): { trigger: DashboardLayoutNode; fields: DashboardLayoutNode[] } {
  return {
    trigger: { id: id + '-toggle', kind: 'icon', style: iconStyle, icon: 'i-lucide-search', symbol: 'magnifyingglass',
      accessibility_label: open ? closeLabel : label, action: toggle },
    fields: open ? [{ id, kind: 'search', style: 'search', accessibility_label: label, text: q ?? '', input_key: 'q', action: edit }] : [],
  }
}
