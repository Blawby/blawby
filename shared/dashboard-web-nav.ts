import type { ShellWorkspace } from '../apps/dashboard/src/host'
import type { DashboardLevel } from './dashboard-route'
import { dashboardWidthQueries as widths } from './dashboard-web-css'

export const escapeDashboardHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]!)

export function dashboardCssNumber(value: number) {
  const number = Number(value)
  if (!Number.isFinite(number)) throw new Error('Invalid dashboard CSS number')
  return number
}

export function dashboardCssFont(family: string) {
  if (family !== 'Poppins' && family !== 'Jost') throw new Error('Invalid dashboard font family')
  return family
}

export function dashboardTabs(workspace: ShellWorkspace | undefined, levels: readonly DashboardLevel[], scopeKnown = true) {
  return !workspace || !scopeKnown || levels.some(level => level.tabs === false) ? [] : workspace.sections
}

export const dashboardNavIcons = ['bookmark', 'calendar-days', 'layout-grid', 'message-square', 'menu', 'circle-alert', 'plus'] as const
/**
 * Every Lucide icon the server-drawn first paint can draw: the nav's, the calendar frames' own, and the business calendar toolbar's
 * (server/utils/business-calendar.ts). The build bundles only these (nuxt.config.ts, `#dashboard-frame-icons`).
 */
export const dashboardFrameIcons = [...dashboardNavIcons, 'arrow-up', 'calendar-plus', 'chevron-down', 'chevron-left', 'chevron-right', 'clock',
  'list', 'search', 'settings', 'sliders-horizontal', 'triangle-alert', 'users',
  'brush-cleaning', 'calendar-check', 'circle-check', 'credit-card', 'house', 'list-checks', 'messages-square',
  'package', 'pencil', 'scale', 'star', 'ticket', 'utensils', 'wrench'] as const
const svg = (icon: string) => `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><use href="#dashboard-icon-${escapeDashboardHtml(icon)}"/></svg>`

/** The same bar is emitted in the document and used by the interactive web shell. */
export function dashboardNavMarkup(workspace: ShellWorkspace, tabs: readonly ShellWorkspace['sections'][number][], active: string | undefined,
  { unread, todayWork }: { unread?: boolean | 'unavailable'; todayWork?: boolean }, account: { name: string; image: string | null } | undefined, interactive: boolean) {
  const { navigation: nav, chrome } = workspace
  const esc = escapeDashboardHtml
  const menu = tabs.find(section => section.id === 'menu')
  const others = tabs.filter(section => section !== menu)
  const size = dashboardCssNumber
  const styles = `--nav-height:${size(nav.height)}px;--nav-icon:${size(nav.icon_size)}px;--nav-gap:${size(nav.gap)}px;--nav-label-size:${size(nav.font_size)}px;--nav-font:${dashboardCssFont(nav.font_family)};--nav-weight:${size(nav.font_weight)};--nav-selected-weight:${size(nav.selected_font_weight)};--nav-border:${size(nav.border_width)}px;--nav-badge:${size(nav.badge_size)}px;--nav-badge-error:${size(nav.badge_error_size)}px;--nav-badge-x:${-size(nav.badge_offset_x)}px;--nav-badge-y:${size(nav.badge_offset_y)}px;--nav-tabs:${others.length};--nav-end:${menu ? 1 : 0}`
  const identity = (to: string, label: string, className: string, content: string) => interactive
    ? `<a class="${className}" href="${esc(to)}" aria-label="${esc(label)}"${className === 'dn-avatar' ? ' data-testid="dashboard-account-link"' : ''}>${content}</a>`
    : `<span class="${className}">${content}</span>`
  const dot = (label: string, id: string) => `<span class="dn-badge"${interactive ? ` data-testid="${id}"` : ''} role="img" aria-label="${esc(label)}"></span>`
  const badge = unread === 'unavailable'
    ? `<span class="dn-badge dn-badge-error"${interactive ? ' data-testid="dashboard-nav-unread-unavailable"' : ''} role="img" aria-label="${esc(nav.unread_unavailable_label)}">${svg('circle-alert')}</span>`
    : unread ? dot(nav.unread_label, 'dashboard-nav-unread') : ''
  const tab = (section: ShellWorkspace['sections'][number]) => {
    const selected = section.id === active
    return `<a class="dn-tab${section === menu ? ' dn-menu' : ''}" href="${esc(section.to)}" aria-label="${esc(section.label)}"${selected ? ' aria-current="page"' : ''}${interactive && section === menu ? ' data-testid="dashboard-nav-menu"' : ''}>`
      + `<span class="dn-picture">${svg(section.icon.replace(/^i-lucide-/, ''))}</span><span class="dn-label"${interactive ? ' data-testid="dashboard-nav-label"' : ''}>${esc(section.label)}</span>`
      + (section.indicator === 'unread_conversations' ? badge : section.indicator === 'today_work' && todayWork ? dot(nav.today_work_label, 'dashboard-nav-today-work') : '') + '</a>'
  }
  const brand = identity(workspace.sections[0]?.to ?? '/dashboard', chrome.home_label, 'dn-brand',
    `<img src="${esc(chrome.mark)}" alt=""><span>${esc(chrome.wordmark)}</span>`)
  const avatar = account ? identity(chrome.account_to, chrome.account_label.replace('{name}', account.name), 'dn-avatar',
    account.image ? `<img src="${esc(account.image)}" alt="">` : esc(account.name.split(/\s+/).map(part => part.slice(0, 1)).join('').slice(0, 2).toUpperCase())) : ''
  return `<nav class="dashboard-nav"${interactive ? ' data-testid="dashboard-nav"' : ''} data-shell="nav" aria-label="${esc(nav.label)}"${tabs.length ? ' data-tabs=""' : ''} style="${esc(styles)}">`
    + `<div class="dn-start">${brand}</div>${others.length ? `<div class="dn-tabs">${others.map(tab).join('')}</div>` : ''}`
    + `<div class="dn-end">${avatar}${menu ? tab(menu) : ''}</div></nav>`
}

export const dashboardNavCss = `
.dashboard-nav,.dashboard-nav *{box-sizing:border-box}
.dashboard-nav{position:relative;display:flex;flex:none;align-items:center;gap:16px;height:72px;padding-inline:16px;border-bottom:1px solid var(--ink-border);background:var(--ink-background);color:var(--ink-secondary);font:500 14px/20px Poppins,sans-serif}
.dashboard-nav a{color:inherit;text-decoration:none}
.dn-start,.dn-tabs,.dn-end,.dn-brand,.dn-tab,.dn-avatar{display:flex;align-items:center}
.dn-start{flex:1;min-height:32px}.dn-end{flex:1 1 0;justify-content:flex-end;align-self:stretch;gap:12px}
.dn-tabs{gap:24px;align-self:stretch}
.dn-brand{gap:10px;color:var(--ink-body)!important;font:20px/28px Jost,sans-serif;letter-spacing:-.2px}
.dn-brand span{display:none}.dn-brand img{width:32px;height:32px;border-radius:9px}
.dn-avatar{width:40px;height:40px;flex:none;justify-content:center;border-radius:50%;background:var(--ink-card);font-size:16px;overflow:hidden}
.dn-avatar img{width:100%;height:100%;object-fit:cover}
.dn-tab{position:relative;justify-content:center;padding:8px 16px;min-width:0}
.dn-tab[aria-current]{color:var(--ink-text)}
.dn-tabs .dn-tab[aria-current]:after{content:"";position:absolute;left:16px;right:16px;bottom:0;height:2px;background:currentColor}
.dn-picture{display:none}.dn-picture svg,.dn-badge svg{display:block;width:100%;height:100%}
.dn-menu{width:40px;height:40px;border-radius:50%;padding:0;background:var(--ink-card);color:var(--ink-text)!important}
.dn-menu[aria-current]{background:var(--ink-accent-10);color:var(--ink-accent)!important}
.dn-menu .dn-picture{display:block;width:20px;height:20px}.dn-menu .dn-label{display:none}
.dn-badge{display:block;width:var(--nav-badge);height:var(--nav-badge);margin-left:6px;border-radius:50%;background:var(--ink-accent)}
.dn-badge-error{background:transparent;color:var(--ink-accent);width:var(--nav-badge-error);height:var(--nav-badge-error)}
@media ${widths.sm}{.dashboard-nav{padding-inline:24px}}
@media ${widths.lg}{.dn-brand span{display:block}}
@media not all and ${widths.md}{
.dashboard-nav[data-tabs]{order:1;height:var(--nav-height);padding:0;gap:0;border-bottom:0;border-top:var(--nav-border) solid var(--ink-border);font:var(--nav-weight) var(--nav-label-size)/normal var(--nav-font),sans-serif}
.dashboard-nav[data-tabs] .dn-start,.dashboard-nav[data-tabs] .dn-avatar,.dashboard-nav[data-tabs] .dn-tab:after{display:none}
.dashboard-nav[data-tabs] .dn-tabs,.dashboard-nav[data-tabs] .dn-end{flex-basis:0;gap:0;min-width:0}
.dashboard-nav[data-tabs] .dn-tabs{flex-grow:var(--nav-tabs)}.dashboard-nav[data-tabs] .dn-end{flex-grow:var(--nav-end)}
.dashboard-nav[data-tabs] .dn-tab{flex:1 1 0;align-self:stretch;flex-direction:column;padding:0;gap:var(--nav-gap);height:auto;width:auto;border-radius:0;background:transparent;color:inherit!important}
.dashboard-nav[data-tabs] .dn-tab[aria-current]{color:var(--ink-accent)!important;font-weight:var(--nav-selected-weight)}
.dashboard-nav[data-tabs] .dn-picture{display:block;width:var(--nav-icon);height:var(--nav-icon)}
.dashboard-nav[data-tabs] .dn-label{display:block;white-space:nowrap}
.dashboard-nav[data-tabs] .dn-badge{position:absolute;top:calc(50% - (var(--nav-icon) + var(--nav-gap) + var(--nav-label-size) * 1.2) / 2 + var(--nav-badge-y));left:calc((100% + var(--nav-icon)) / 2 + var(--nav-badge-x) - var(--nav-badge));margin-left:0}
}
`
