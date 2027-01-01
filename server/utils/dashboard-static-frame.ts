import icons from '#dashboard-frame-icons'
import type { ShellWorkspace } from '../../apps/dashboard/src/host'
import type { DashboardLevel } from '~/shared/dashboard-route'
import { calendarFramePressEnd, calendarFrameVisible, dashboardFrameCommit, dashboardFrameFonts, dashboardFrameId as id } from '~/shared/dashboard-frame'
import { dashboardGridCss, dashboardGridId, layoutGridSteps } from '~/shared/dashboard-grid'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { dashboardInkVariable, dashboardWidthQueries } from '~/shared/dashboard-web-css'
import { filterChipStyle, layoutBox, layoutIconSize, layoutIsChip, layoutLabel, layoutScrollsChips } from '~/shared/dashboard-layout-presentation'
import type { DashboardPage } from '~/shared/dashboard-first-paint'
import type { DashboardLayout, DashboardLayoutNode, DashboardLayoutStyle } from '~/shared/dashboard-layout'
import { dashboardCssFont, dashboardCssNumber, dashboardNavIcons, dashboardNavMarkup, dashboardTabs, escapeDashboardHtml } from '~/shared/dashboard-web-nav'

import { calendarFrame, calendarYearFrame } from './dashboard-calendar-frame'

const esc = escapeDashboardHtml
export const dashboardNavSymbols = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"><defs>'
  + dashboardNavIcons.map(name => {
    const icon = icons.icons[name]
    if (!icon) throw new Error(`Missing dashboard icon ${name}`)
    return `<symbol id="dashboard-icon-${name}" viewBox="0 0 ${icon.width ?? icons.width} ${icon.height ?? icons.height}">${icon.body}</symbol>`
  }).join('') + '</defs></svg>'

const css = `#${id}{position:fixed;inset:0;z-index:20;display:flex;flex-direction:column;contain:strict;background:var(--ink-background);color:var(--ink-text);overflow:hidden}
#${id} *{box-sizing:border-box}
#${id} .ds-content{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;align-items:center}
#${id} .ds-content *{flex-shrink:0}
#${id} h1,#${id} h2,#${id} p{margin:0;font-weight:normal}
#${id}{--ds-gutter:${dashboardPresentation.card_padding}px}
@media ${dashboardWidthQueries.sm}{#${id}{--ds-gutter:24px}}
#${id} .ds-failure{margin:auto;padding:var(--ds-gutter);display:flex;flex-direction:column;align-items:center;gap:${dashboardPresentation.gap}px;text-align:center;font:${dashboardPresentation.body_size}px Poppins,sans-serif}
#${id} .ds-failure button{background:var(--ink-text);color:var(--ink-background);border:0;padding:var(--ds-gutter);border-radius:${dashboardPresentation.corner_radius}px;cursor:pointer}
`

const todayCss = `#${id}[${dashboardFrameFonts}]>:is(.dashboard-nav,.ds-content),#${id}[${dashboardFrameFonts}]~#root{visibility:hidden}
#${id} .ds-layout{width:100%;height:100%;overflow:hidden;display:flex;flex-direction:column;align-items:center;font-size:14px}
#${id} .ds-layout :where(div,main,a,img,p,h1,h2){position:relative;min-width:0;min-height:0;flex-shrink:0;border-style:solid;border-width:0}
#${id} .ds-layout :where(p,h1,h2,span){white-space:pre-wrap;overflow-wrap:break-word}
#${id} .ds-layout :where(a){color:inherit;text-decoration:none}
#${id} .ds-layout [data-ds-underlined]{text-decoration:underline}
#${id} .ds-layout [data-ds-photo]{position:absolute;inset:0}
#${id} .ds-layout [data-grid-cell]{display:flex;flex-direction:column}
#${id} .ds-layout iframe{position:absolute;border:0;width:calc(var(--ds-preview-width)*1px);height:calc(var(--ds-preview-width)*1px/var(--ds-preview-ratio));transform-origin:top left;transform:scale(tan(atan2(100cqw,calc(var(--ds-preview-width)*1px))));pointer-events:none}
`

// Listen ahead of the defer tags. React owns the commit and the inline code handles boot failures.
const boot = `(()=>{const hooks=new AbortController(),options={capture:true,signal:hooks.signal};let failed=false;
const fail=()=>{failed=true;const frame=document.getElementById('${id}'),template=frame?.querySelector('template');if(!template)return;
frame.removeAttribute('data-calendar-fonts');frame.removeAttribute('${dashboardFrameFonts}');frame.replaceChildren(template.content);frame.querySelector('button').addEventListener('click',()=>location.reload());hooks.abort()};
window.addEventListener('error',e=>{if(e.target instanceof HTMLScriptElement?e.target.src.startsWith(location.origin+'/_expo/static/js/web/'):
e instanceof ErrorEvent&&(!e.filename||e.filename.startsWith(location.origin+'/_expo/static/js/web/')))fail()},options);
window.addEventListener('unhandledrejection',fail,options);
window.addEventListener('${dashboardFrameCommit}',()=>hooks.abort(),options);
window.addEventListener('${id}',()=>{if(failed)fail()},options)})()`

const layoutInk = Object.fromEntries(Object.keys(dashboardPresentation.light).map(key => {
  const ink = key as keyof typeof dashboardPresentation.light
  return [ink, ink === 'shadow' ? dashboardPresentation.light.shadow : `var(${dashboardInkVariable(ink)})`]
})) as typeof dashboardPresentation.light
const ink = { ...layoutInk, error: layoutInk.accent }
const unitless = new Set(['aspectRatio', 'flexBasis', 'flexGrow', 'flexShrink', 'fontWeight'])
const cssProperties: Record<string, string> = { paddingHorizontal: 'padding-inline', paddingVertical: 'padding-block' }
function declarations(style: object) {
  let css = ''
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined) continue
    const property = cssProperties[key] ??= key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())
    const text = key === 'boxShadow'
      ? value.map(({ offsetX, offsetY, blurRadius, color }: { offsetX: number; offsetY: number; blurRadius: number; color: string }) =>
        `${offsetX}px ${offsetY}px ${blurRadius}px ${color}`).join(',')
      : typeof value === 'number' ? dashboardCssNumber(value) + (unitless.has(key) ? '' : 'px')
      : key === 'fontFamily' ? dashboardCssFont(value) : value === 'auto' && key === 'textAlign' ? 'start' : value
    css += `;${property}:${text}`
  }
  return css
}

function todayFrame(document: unknown, url: URL) {
  const layout = (document as { screen?: { layout?: DashboardLayout } } | null)?.screen?.layout
  if (layout?.body.id !== 'today-body') return
  const { header, body, styles } = layout
  const classNames = new Map<string, string>()
  const rules: string[] = []
  const grids = new Map<string, string>()
  const styleOf = (node: DashboardLayoutNode) => node.style ? styles[node.style]! : {}
  function rule(key: string, properties: () => string) {
    let name = classNames.get(key)
    if (!name) {
      name = `ds-${classNames.size}`
      classNames.set(key, name)
      rules.push(`#${id} .${name}{${properties()}}`)
    }
    return name
  }
  const cssBox = (s: DashboardLayoutStyle) => declarations(layoutBox(s, ink))
  const cssLabel = (s: DashboardLayoutStyle) => declarations(layoutLabel(s, ink))
  const row = 'display:flex;flex-direction:row'
  const column = 'display:flex;flex-direction:column'
  const part = (node: DashboardLayoutNode) => ` data-first-part="${esc(node.id)}"`
  function iconMarkup(node: DashboardLayoutNode, s: DashboardLayoutStyle) {
    const name = node.icon?.replace(/^i-lucide-/, '')
    const icon = name && icons.icons[name]
    if (!icon) throw new Error('Unknown first-paint icon ' + node.icon)
    const size = dashboardCssNumber(layoutIconSize(s))
    const nameOfRule = rule('icon:' + node.style, () => 'flex:none' + cssLabel(s))
    return `<svg class="${nameOfRule}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon.body}</svg>`
  }
  function link(node: DashboardLayoutNode) {
    const action = node.action
    return action?.kind === 'route' && action.presentation !== 'dialog' && !action.draft ? ` href="${esc(action.to)}"` : ''
  }
  function inlinePart(node: DashboardLayoutNode) {
    const href = link(node)
    const tag = href ? 'a' : 'span'
    const cls = node.style ? ` class="${rule('inline:' + node.style, () => cssLabel(styleOf(node)))}"` : ''
    return `<${tag}${href}${cls}${node.action ? ' data-ds-underlined' : ''}>${esc(node.text ?? '')}</${tag}>`
  }
  function draw(node: DashboardLayoutNode, renderedChildren?: readonly DashboardLayoutNode[]): string {
    const s = styleOf(node)
    const href = link(node)
    const tag = href ? 'a' : 'div'
    const card = node.role === 'listitem' ? ` data-first-part="today-card" data-first-card="${esc(node.id)}"` : node === header ? part(node) : ''
    const children = renderedChildren ?? node.children
    if (node.kind === 'image') {
      const cls = rule('image:' + node.style, () => cssBox(s) + `;object-fit:${s.image_fit ?? 'fill'}`)
      const image = `<img class="${cls}" src="${esc(node.url!)}" alt=""${children?.length ? ' data-ds-photo' : node.id === 'today-empty-image' ? part(node) : ''}>`
      return children?.length ? `<div class="${cls}">${children.map(child => draw(child)).join('')}${image}</div>` : image
    }
    if (node.kind === 'icon') return iconMarkup(node, s)
    if (node.kind === 'preview') {
      const cls = rule('preview:' + node.style, () => cssBox(s) + `;container-type:inline-size;overflow:hidden;--ds-preview-width:${dashboardCssNumber(s.preview_viewport_width!)};--ds-preview-ratio:${dashboardCssNumber(s.image_ratio!)}`)
      const src = new URL(node.url!, url)
      const sandbox = src.origin === url.origin ? 'allow-scripts' : 'allow-scripts allow-same-origin'
      return `<div class="${cls}"${part(node)}><iframe src="${esc(src.href)}" title="${esc(node.accessibility_label ?? '')}" sandbox="${sandbox}" referrerpolicy="no-referrer" tabindex="-1" loading="lazy"></iframe></div>`
    }
    if (node.kind === 'text') {
      const heading = node.role === 'heading'
      const copy = children?.some(child => child.action) ? children.map(child => inlinePart(child)).join('')
        : esc(node.text ?? '') + (children?.map(child => inlinePart(child)).join('') ?? '')
      if (node.action) {
        const chip = layoutIsChip(node)
        const cls = rule(`control:${node.style}:${node.selected}`, () => column + declarations(chip ? filterChipStyle(ink, node.selected).box : layoutBox(s, ink)))
        const label = rule(`label:${node.style}:${node.selected}`, () => declarations(chip ? filterChipStyle(ink, node.selected).label : layoutLabel(s, ink)))
        return `<${tag}${href}${part(node)} class="${cls}"${node.role === 'tab' ? ` role="tab" aria-selected="${node.selected}"` : ''}${node.selected ? ' aria-current="page"' : ''}><span class="${label}">${copy}</span></${tag}>`
      }
      const textTag = heading ? node.id === 'today-title' ? 'h1' : 'h2' : 'p'
      const cls = rule('text:' + node.style, () => cssBox(s) + cssLabel(s))
      return `<${textTag}${heading ? part(node) : ''} class="${cls}">${copy}</${textTag}>`
    }
    if (node.kind === 'grid') {
      const steps = layoutGridSteps(s)
      const gap = dashboardCssNumber(s.gap ?? 0)
      const key = dashboardGridId('layout', gap, steps)
      if (!grids.has(key)) grids.set(key, `<style id="dashboard-grid-${key}">${dashboardGridCss(key, gap, steps)}</style>`)
      const cls = rule('grid:' + node.style, () => row + cssBox(s) + ';flex-wrap:wrap')
      return `<div data-grid="${key}"${part(node)} class="${cls}">${children?.map(child => `<div data-grid-cell="${key}">${draw(child)}</div>`).join('') ?? ''}</div>`
    }
    const isRow = node.kind === 'row'
    const scrolling = layoutScrollsChips(node, s)
    const cls = rule(`${scrolling ? 'strip' : node.kind}:${node.style}`, () => scrolling
      ? row + declarations({ width: s.fill_width ? '100%' : s.width, maxWidth: s.max_width ?? '100%',
        ...(s.grow && { flexGrow: 1, flexBasis: 0 }) }) + ';flex-shrink:1;overflow:auto;scrollbar-width:none'
      : (isRow ? row : column) + cssBox(s) + (node.kind === 'divider' ? `;border-bottom:${s.border_width ?? 1}px solid ${ink.border}` : ''))
    const inside = children?.map(child => draw(child)).join('') ?? ''
    return `<${tag}${href}${card} class="${cls}"${node.role === 'tablist' ? ` role="tablist" aria-label="${esc(node.accessibility_label!)}"` : ''}>${scrolling ? `<div class="${rule('scroll:' + node.style, () => row + ';align-items:center' + declarations({ gap: s.gap ?? 8 }))}">${inside}</div>` : inside}</${tag}>`
  }

  // A section's heading is painted with its first item. Bound the amount of offscreen agenda we emit.
  let remaining = 9
  let heading: DashboardLayoutNode | undefined
  let contents = ''
  for (const node of body.children ?? []) {
    if (node.id.startsWith('today-section:')) { heading = node; continue }
    if (node.role === 'list') {
      if (!node.children?.length) continue
      if (!remaining) break
      if (heading) contents += draw(heading)
      const items = node.children.slice(0, remaining)
      remaining -= items.length
      contents += draw(node, items)
      if (items.length < node.children.length) break
    } else contents += draw(node)
    heading = undefined
  }
  const bodyClass = rule('body:' + body.style, () => column + cssBox(styleOf(body)))
  const content = `<div class="ds-layout">${draw(header)}<main inert class="${bodyClass}">${contents}</main></div>`
  return { css: `${[...grids.values()].join('')}<style>${todayCss}${rules.join('')}</style>`, content }
}

export function dashboardStaticFrame(workspace: ShellWorkspace, levels: readonly DashboardLevel[],
  document: unknown, marks: Parameters<typeof dashboardNavMarkup>[3], account: { name: string; image: string | null }, words: DashboardPage['app_words'], url: URL, idleScripts: readonly string[], entry: string) {
  const level = levels.at(-1)
  const calendar = level?.screen === 'business_calendar' ? calendarFrame(document, url) : undefined
  const agenda = level?.screen === 'today' ? todayFrame(document, url) : undefined
  const preview = calendar ?? agenda ?? (level?.screen === 'business_calendar' ? calendarYearFrame(document) : undefined)
  const failure = `<template><div class="ds-failure" role="alert"><h1>${esc(words.failed)}</h1><p>${esc(words.detail)}</p><button type="button">${esc(words.retry)}</button></div></template>`
  const frame = `<div id="${id}"${calendar ? ' data-calendar-frame data-calendar-fonts' : agenda ? ' ' + dashboardFrameFonts : ''}>${dashboardNavMarkup(workspace, dashboardTabs(workspace, levels), level?.tab, marks, account, false)}<div class="ds-content">${preview?.content ?? ''}</div>${failure}</div>`
  // Fetch the editors and Messages after the opening calendar paints. Metro evaluates them through its existing imports.
  const warm = calendar && idleScripts.length ? `requestAnimationFrame(()=>{
    const read=()=>{
      for(const href of ${JSON.stringify(idleScripts).replace(/</g, '\\u003c')}){
        if(document.querySelector('script[src="'+href+'"]'))continue;
        const link=document.createElement('link');link.rel='preload';link.as='script';link.fetchPriority='low';link.href=href;document.head.append(link)
      }
    };if(window.requestIdleCallback)window.requestIdleCallback(read,{timeout:32});else window.setTimeout(read,0)
  })` : ''
  // The opening words use the same face as the live grid. Reveal their first layout after its metrics are available.
  const present = calendar ? `const input=new AbortController(),options={capture:true,signal:input.signal};let pointer;
  const parsed=new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  const open=()=>{const script=document.createElement('script');script.src=${JSON.stringify(entry)};document.head.append(script)};
  frame.addEventListener('pointerdown',event=>{
    if(!event.isPrimary||event.button!==0||!event.target.closest('a,button'))return;
    pointer=event.pointerId;frame.setAttribute('data-calendar-pressing','')
  },options);
  const settled=event=>{
    if(pointer===undefined||(event.type!=='blur'&&event.pointerId!==pointer))return;
    pointer=undefined;setTimeout(()=>{
      if(pointer!==undefined)return;
      frame.removeAttribute('data-calendar-pressing');frame.dispatchEvent(new Event('${calendarFramePressEnd}'))
    },0)
  };
  for(const event of ['pointerup','pointercancel'])window.addEventListener(event,settled,options);
  window.addEventListener('blur',settled,{signal:input.signal});
  window.addEventListener('${dashboardFrameCommit}',()=>input.abort(),{once:true});
  frame.addEventListener('click',event=>{
    const button=event.target.closest('[data-calendar-select]');if(!button)return;
    frame.querySelector('[data-calendar-select][aria-pressed="true"]')?.setAttribute('aria-pressed','false');
    button.setAttribute('aria-pressed','true')
  },options);void frame.offsetWidth;document.fonts.ready.then(()=>{
    frame.removeAttribute('data-calendar-fonts');window.dispatchEvent(new Event('${calendarFrameVisible}'));
    requestAnimationFrame(()=>requestAnimationFrame(()=>void parsed.then(open)));
    ${warm}
  })` : ''
  // Reveal the agenda in its own faces while Expo loads independently.
  const agendaFonts = agenda ? `void frame.offsetWidth;document.fonts.ready.then(()=>frame.removeAttribute('${dashboardFrameFonts}'));` : ''
  const announce = `{const frame=document.getElementById('${id}');window.dispatchEvent(new Event('${id}'));${present}${agendaFonts}}`
  return {
    calendar: calendar !== undefined,
    beforeHead: `<script>${boot}</script>`,
    styles: `<style>${css}</style>${preview?.css ?? ''}`,
    root: `${frame}<div id="root"></div><script>${announce}</script>`,
  }
}
