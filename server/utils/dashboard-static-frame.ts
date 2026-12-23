import { icons } from '@iconify-json/lucide'
import type { ShellWorkspace } from '../../apps/dashboard/src/host'
import type { DashboardLevel } from '~/shared/dashboard-route'
import { calendarFramePressEnd, calendarFrameVisible, dashboardFrameCommit, dashboardFrameId as id } from '~/shared/dashboard-frame'
import { dashboardGridCss, dashboardGridId, layoutGridSteps } from '~/shared/dashboard-grid'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { dashboardWidthQueries } from '~/shared/dashboard-web-css'
import type { DashboardPage } from '~/shared/dashboard-first-paint'
import type { DashboardLayout, DashboardLayoutNode, DashboardLayoutStyle } from '~/shared/dashboard-layout'
import { dashboardCssFont, dashboardCssNumber, dashboardNavIcons, dashboardNavMarkup, dashboardTabs, escapeDashboardHtml } from '~/shared/dashboard-web-nav'

import { calendarFrame, calendarYearFrame } from './dashboard-calendar-frame'

const esc = escapeDashboardHtml
const symbols = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"><defs>'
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
#${id} .ds-ranges{overflow:auto;scrollbar-width:none;flex-shrink:1;max-width:100%}
#${id} .ds-ranges a{text-decoration:none;flex:none}
#${id} .ds-launcher svg{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#${id} .ds-failure{margin:auto;padding:var(--ds-gutter);display:flex;flex-direction:column;align-items:center;gap:${dashboardPresentation.gap}px;text-align:center;font:${dashboardPresentation.body_size}px Poppins,sans-serif}
#${id} .ds-failure button{background:var(--ink-text);color:var(--ink-background);border:0;padding:var(--ds-gutter);border-radius:${dashboardPresentation.corner_radius}px;cursor:pointer}
`

// Listen ahead of the defer tags. React owns the commit; the inline code only moves the frame out of its container and handles boot failures.
const boot = `(()=>{const hooks=new AbortController(),options={capture:true,signal:hooks.signal};let failed=false;
const fail=()=>{failed=true;const frame=document.getElementById('${id}'),template=frame?.querySelector('template');if(!template)return;
frame.removeAttribute('data-calendar-fonts');frame.replaceChildren(template.content);frame.querySelector('button').addEventListener('click',()=>location.reload());hooks.abort()};
window.addEventListener('error',e=>{if(e.target instanceof HTMLScriptElement?e.target.src.startsWith(location.origin+'/_expo/static/js/web/'):
e instanceof ErrorEvent&&(!e.filename||e.filename.startsWith(location.origin+'/_expo/static/js/web/')))fail()},options);
window.addEventListener('unhandledrejection',fail,options);
window.addEventListener('${dashboardFrameCommit}',()=>hooks.abort(),options);
window.addEventListener('${id}',()=>{if(failed)fail()},options)})()`

const aligned = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', between: 'space-between' } as const
const ink = (key: string | undefined) => {
  if (key === undefined) return undefined
  if (!['background', 'card', 'text', 'secondary', 'border', 'accent', 'success_accent', 'error'].includes(key)) throw new Error('Invalid agenda ink')
  return `var(--ink-${key})`
}

/** The first-frame boxes use the agenda's dimensions, typography, and ink. Interactive layout nodes stay with Expo. */
function box(style: DashboardLayoutStyle, direction: 'row' | 'column' = 'column', text = false) {
  const px = (value: number | undefined) => value === undefined ? undefined : `${dashboardCssNumber(value)}px`
  const values = {
    display: 'flex', 'flex-direction': direction, gap: px(style.gap), 'flex-grow': style.grow ? 1 : undefined,
    'flex-shrink': style.grow ? 1 : undefined, 'flex-wrap': style.wrap ? 'wrap' : undefined,
    'padding-inline': px(style.padding_x), 'padding-block': px(style.padding_y),
    width: style.fill_width ? '100%' : px(style.width), height: px(style.height),
    'max-width': px(style.max_width), 'min-height': px(style.min_height),
    'align-items': style.align && aligned[style.align], 'justify-content': style.justify && aligned[style.justify],
    'border-radius': px(style.radius), border: style.border_width ? `${px(style.border_width)} solid ${ink(style.border_color) ?? 'transparent'}` : undefined,
    background: ink(style.background), 'aspect-ratio': style.image_ratio === undefined ? undefined : dashboardCssNumber(style.image_ratio),
    color: text ? ink(style.foreground ?? 'text') : undefined,
    'font-family': text && style.font_family !== undefined ? `${dashboardCssFont(style.font_family)},sans-serif` : undefined,
    'font-weight': text && style.font_weight !== undefined ? dashboardCssNumber(style.font_family === 'Poppins' && style.font_weight === 700 ? 600 : style.font_weight) : undefined,
    'font-size': text ? px(style.font_size) : undefined, 'line-height': text ? px(style.line_height) : undefined,
    'text-align': text && style.text_align === 'center' ? 'center' : undefined,
  }
  return Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}:${value}`).join(';')
}

function todayFrame(document: unknown) {
  const layout = (document as { screen?: { layout?: DashboardLayout } } | null)?.screen?.layout
  if (!layout || layout.body.id !== 'today-body' || layout.header.id !== 'today-toolbar') return
  const styleOf = (node: DashboardLayoutNode) => node.style ? layout.styles[node.style]! : {}
  const rules = new Map<string, string>()
  function style(node: DashboardLayoutNode, mode: 'row' | 'label' | 'text' | 'grid' | 'column' = 'column') {
    const key = `${mode}:${node.style ?? ''}${mode === 'text' && node.action ? ':action' : ''}`
    const existing = rules.get(key)
    if (existing) return existing
    const name = `ds-${rules.size}`
    const settings = styleOf(node)
    const geometry = mode === 'grid' ? { ...settings, wrap: true }
      : mode === 'text' && node.action ? { ...settings, background: undefined, foreground: 'text' as const } : settings
    const properties = box(geometry, mode === 'grid' || mode === 'row' ? 'row' : 'column', mode === 'label' || mode === 'text')
    rules.set(key, name)
    styles.push(`#${id} .${name}{${properties}${mode === 'text' ? ';display:block' : ''}}`)
    return name
  }
  const styles: string[] = []
  const ranges = layout.header.children?.find(node => node.id === 'today-ranges')
  const pills = ranges?.children?.map(node => {
    if (node.action?.kind !== 'route' || !node.text) return ''
    return `<a data-first-part="${esc(node.id)}" href="${esc(node.action.to)}"${node.selected ? ' aria-current="page"' : ''}
      class="${style(node, 'label')}">${esc(node.text)}</a>`
  }).join('')
  const launcher = layout.header.children?.find(node => node.style === 'launcher')
  const header = `<div class="${style(layout.header, 'row')}">`
    + (ranges ? `<div class="ds-ranges ${style(ranges, 'row')}" role="group" aria-label="${esc(ranges.accessibility_label ?? '')}">${pills}</div>` : '')
    + (launcher ? `<span aria-hidden="true" data-first-part="today-launcher" class="ds-launcher ${style(launcher)}"><svg viewBox="0 0 24 24" class="${style(launcher.children![0]!)}"><use href="#dashboard-icon-plus"/></svg></span>` : '') + '</div>'

  // Only the visible agenda text is painted. Its known artwork and action icons reserve their document-sized boxes.
  function cardContent(node: DashboardLayoutNode): string {
    if (node.kind === 'image' || node.kind === 'icon' || node.kind === 'divider') return `<span class="${style(node)}"></span>`
    if (node.kind === 'text' && node.text) {
      const heading = node.role === 'heading'
      const tag = node.id === 'today-title' ? 'h1' : heading ? 'h2' : 'p'
      // The browser's text element is a block; flex geometry belongs to its parent.
      return `<${tag}${heading ? ` data-first-part="${esc(node.id)}"` : ''} class="${style(node, 'text')}">${esc(node.text)}</${tag}>`
    }
    const children = node.id === 'today-list' ? node.children?.slice(0, 3) : node.children
    return `<div class="${style(node, node.kind === 'row' ? 'row' : 'column')}"${node.role === 'listitem' ? ` data-first-part="today-card" data-first-card="${esc(node.id)}"` : ''}>${children?.map(cardContent).join('') ?? ''}</div>`
  }

  const gridStyles = new Map<string, string>()
  // Above the fold is the headline and the first three cards, in document order: a section's heading is painted only with a card under it.
  let room = 3
  const body = layout.body.children?.map(node => {
    if (node.kind !== 'grid') {
      if (node.id.startsWith('today-section:')) return room > 0 ? cardContent(node) : ''
      // The personal agenda's visits are one column list.
      return ['today-title', 'today-empty', 'today-website', 'cleaning-assignments', 'today-list'].includes(node.id) ? cardContent(node) : ''
    }
    if (room <= 0 || !(node.id === 'today-schedule' || node.id === 'today-list' || node.id.startsWith('today-list:'))) return ''
    const settings = styleOf(node)
    const steps = layoutGridSteps(settings)
    const gap = dashboardCssNumber(settings.gap ?? 0)
    const key = dashboardGridId('layout', gap, steps)
    gridStyles.set(key, `<style id="dashboard-grid-${key}">${dashboardGridCss(key, gap, steps)}</style>`)
    const shown = node.children?.slice(0, room) ?? []
    room -= shown.length
    const cards = shown.map(card => `<div data-grid-cell="${key}" style="display:flex;flex-direction:column">${cardContent(card)}</div>`).join('')
    return `<div data-first-part="${esc(node.id)}" data-grid="${key}" class="${style(node, 'grid')}">${cards}</div>`
  }).join('')
  const content = `${header}<main aria-hidden="true" inert class="${style(layout.body)}">${body}</main>`
  return { css: `${[...gridStyles.values()].join('')}<style>${styles.join('')}</style>`, content }
}

export function writeDashboardStaticFrame(html: string, workspace: ShellWorkspace, levels: readonly DashboardLevel[],
  document: unknown, marks: Parameters<typeof dashboardNavMarkup>[3], account: { name: string; image: string | null }, words: DashboardPage['app_words'], url: URL, editorScripts: readonly string[], entry: string) {
  const level = levels.at(-1)
  const calendar = level?.screen === 'business_calendar' ? calendarFrame(document, url) : undefined
  // Keep downloading the entry while the frame loads its fonts. The frame's script starts it after paint and after the other deferred chunks.
  if (calendar) {
    html = html.replace(`<script src="${entry}" defer fetchpriority="high"></script>`, `<link rel="preload" as="script" href="${entry}">`)
  }
  const preview = calendar ?? (level?.screen === 'today' ? todayFrame(document) : level?.screen === 'business_calendar' ? calendarYearFrame(document) : undefined)
  const failure = `<template><div class="ds-failure" role="alert"><h1>${esc(words.failed)}</h1><p>${esc(words.detail)}</p><button type="button">${esc(words.retry)}</button></div></template>`
  const frame = `<div id="${id}"${calendar ? ' data-calendar-frame data-calendar-fonts' : ''}>${dashboardNavMarkup(workspace, dashboardTabs(workspace, levels), level?.tab, marks, account, false)}<div class="ds-content">${preview?.content ?? ''}</div>${failure}</div>`
  // Fetch the editors after the opening calendar paints. Metro still evaluates them through its existing import.
  const warm = calendar && editorScripts.length ? `requestAnimationFrame(()=>{
    const read=()=>{
      for(const href of ${JSON.stringify(editorScripts).replace(/</g, '\\u003c')}){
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
  const move = `{const frame=document.getElementById('${id}');frame.parentElement.before(frame);window.dispatchEvent(new Event('${id}'));${present}}`
  return html.replace('<head>', () => `<head><script>${boot}</script>`)
    .replace('</head>', () => `<style>${css}</style>${preview?.css ?? ''}</head>`)
    .replace('<div id="root"></div>', () => `${symbols}<div id="root">${frame}</div><script>${move}</script>`)
}

// The definitions survive React's replacement of the contents of #root.
export function dashboardNavSymbols(html: string) {
  return html.replace('<div id="root"></div>', () => `${symbols}<div id="root"></div>`)
}
