import { icons } from '@iconify-json/lucide'
import type { ShellWorkspace } from '../../apps/dashboard/src/host'
import type { DashboardLevel } from '~/shared/dashboard-route'
import type { DashboardLayout, DashboardLayoutNode } from '~/shared/dashboard-layout'
import { dashboardNavIcons, dashboardNavMarkup, dashboardTabs, escapeDashboardHtml } from '~/shared/dashboard-web-nav'

const id = 'dashboard-static-frame'
const esc = escapeDashboardHtml
const symbols = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"><defs>'
  + dashboardNavIcons.map(name => {
    const icon = icons.icons[name]
    if (!icon) throw new Error(`Missing dashboard icon ${name}`)
    return `<symbol id="dashboard-icon-${name}" viewBox="0 0 ${icon.width ?? icons.width} ${icon.height ?? icons.height}">${icon.body}</symbol>`
  }).join('') + '</defs></svg>'

const css = `#${id}{position:fixed;inset:0;z-index:20;display:flex;flex-direction:column;background:var(--ink-background);color:var(--ink-text);overflow:hidden}
#${id} main{flex:1;min-height:0;overflow:hidden;padding:24px 16px;font:14px/21px "Poppins-400",sans-serif}
#${id} main:has(.ds-heading){padding-top:24px;text-align:center}
#${id} h1,#${id} p,#${id} h2{margin:0}
#${id} h1{font:24px/32px "Poppins-600",sans-serif}
#${id} .ds-heading{margin:24px auto 12px;max-width:1200px}
#${id} .ds-screen-label{height:32px;color:var(--ink-secondary)}
#${id} .ds-cards{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;margin:auto;max-width:1200px}
#${id} .ds-card{max-width:380px;min-width:min(300px,100%);flex:1 1 300px;padding:16px;text-align:center}
#${id} .ds-card p{color:var(--ink-secondary)}
@media (min-width:640px){#${id} main{padding-inline:24px}}
@media (min-width:1024px){#${id} h1{font-size:32px;line-height:40px}}
`

// The Expo root may commit an empty Suspense boundary first. Keep the frame next to it until the screen can take over.
const handoff = `(()=>{const frame=document.getElementById('${id}'),root=frame.parentElement;root.before(frame);const watch=new MutationObserver(()=>{if(root.querySelector('[data-dashboard-live-nav]')&&(!frame.hasAttribute('data-today')||root.querySelector('[data-testid="today-title"]'))||root.querySelector('[data-testid="app-failure"],[data-testid="app-offline"],[data-testid="dashboard-context-error"]')){frame.remove();watch.disconnect()}});watch.observe(root,{childList:true,subtree:true})})()`

type TextNode = DashboardLayoutNode & { kind: 'text'; text: string }
function headingIn(node: DashboardLayoutNode): TextNode | undefined {
  if (node.id === 'today-title' && node.kind === 'text' && typeof node.text === 'string') return node as TextNode
  for (const child of node.children ?? []) {
    const heading = headingIn(child)
    if (heading) return heading
  }
}

function todayText(document: unknown) {
  const layout = (document as { screen?: { layout?: DashboardLayout } } | null)?.screen?.layout
  if (!layout) return ''
  const heading = headingIn(layout.body)
  if (!heading) return ''
  const style = heading.style ? layout.styles[heading.style] : undefined
  const inline = style ? `font-family:${style.font_family}-${style.font_weight};font-size:${style.font_size}px;line-height:${style.line_height}px` : ''
  const list = layout.body.children?.find(node => node.id === 'today-list')
  const cards = list?.children?.slice(0, 3).map(card => {
    const children = card.children ?? []
    const lead = children.find(node => node.id.startsWith('open:'))?.children ?? children
    const text = (prefix: string) => lead.find(node => node.kind === 'text' && node.id.startsWith(prefix))?.text
    const title = text('title:') ?? lead.find(node => node.kind === 'text')?.text
    if (!title) return ''
    const detail = text('line:')
    const when = text('when:')
    return `<div class="ds-card">${when ? `<p>${esc(when)}</p>` : ''}<h2>${esc(title)}</h2>${detail ? `<p>${esc(detail)}</p>` : ''}</div>`
  }).join('')
  return `<h1 class="ds-heading" style="${esc(inline)}">${esc(heading.text)}</h1>${cards ? `<div class="ds-cards">${cards}</div>` : ''}`
}

export function writeDashboardStaticFrame(html: string, workspace: ShellWorkspace, levels: readonly DashboardLevel[], title: string,
  document: unknown, unread: boolean | undefined, account: { name: string; image: string | null }) {
  const level = levels.at(-1)
  const tabs = dashboardTabs(workspace, levels)
  const today = level?.screen === 'today' ? todayText(document) : ''
  const label = today ? `<p class="ds-screen-label">${esc(title)}</p>` : `<h1>${esc(title)}</h1>`
  const frame = `<div id="${id}"${today ? ' data-today=""' : ''}>${dashboardNavMarkup(workspace, tabs, level?.tab, unread, account, false)}<main>${label}${today}</main></div>`
  return html.replace('</head>', () => `<style>${css}</style></head>`)
    .replace('<div id="root"></div>', () => `${symbols}<div id="root">${frame}</div><script>${handoff}</script>`)
}

// The definitions survive React's replacement of the contents of #root.
export function dashboardNavSymbols(html: string) {
  return html.replace('<div id="root"></div>', () => `${symbols}<div id="root"></div>`)
}
