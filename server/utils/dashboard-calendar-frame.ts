import { homeCalendarToday } from '~/shared/home-calendar-viewport'
import { icons } from '@iconify-json/lucide'
import { allHomesBreakpoints, allHomesColumns, allHomesDateLabels, allHomesGeometry, allHomesVisual as visual, barParts, dueLabelPlace, type BarDue, calendarNightSelects, calendarOpensReservation, nightWords, reservationCorners, staysInView } from '~/shared/all-homes-layout'
import { calendarDayOffset } from '~/shared/calendar-date'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardFrameId } from '~/shared/dashboard-frame'
import { calendarHomesOperation } from '~/shared/dashboard-first-paint'
import { escapeDashboardHtml as esc } from '~/shared/dashboard-web-nav'
import { STAY_CHANNEL_COLORS } from '~/shared/stay-channels'
import { dashboardWidthQueries } from '~/shared/dashboard-web-css'
import { yearDayAddress, yearDayLabel, yearMonthDays, yearVisual } from '~/shared/year-calendar'

const root = '#' + dashboardFrameId
const px = (n: number) => n + 'px'
const unitless = new Set(['flex', 'flexGrow', 'flexShrink', 'fontWeight'])
function css(style: object) {
  return Object.entries(style).map(([key, value]) => {
    const property = key.replace(/[A-Z]/g, char => '-' + char.toLowerCase())
    if (property === 'padding-horizontal') return 'padding-inline:' + px(Number(value))
    if (property === 'padding-vertical') return 'padding-block:' + px(Number(value))
    return property + ':' + (typeof value === 'number' && !unitless.has(key) ? px(value) : String(value))
  }).join(';')
}

function icon(name: string, size: number) {
  const definition = icons.icons[name]
  if (!definition) throw new Error('Unknown calendar frame icon: ' + name)
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24">${definition.body}</svg>`
}

function text(content: string, className: string) {
  return `<span class="${className}">${esc(content)}</span>`
}

const channelImages = { airbnb: '/images/channels/calendar-airbnb.png', vrbo: '/images/channels/calendar-vrbo.png', direct: '/platform/blawby-192.png' }

/** Paint only the calendar inventory carried by the opening document. CSS selects the width and clips the track and homes to the viewport. */
export function calendarFrame(value: unknown, url: URL) {
  const operation = calendarHomesOperation(value)
  if (!operation?.scope) return undefined
  const { all_homes: document, all_homes_window: inventory } = operation.scope
  if (!inventory.homes.length || document.search || document.back_to) return undefined
  const { presentation: p, labels, locale, today, viewport, today_by_timezone: localToday } = document
  const days = calendarDayOffset(viewport.anchor, inventory.to)
  if (days < 1 || viewport.anchor < inventory.from) throw new Error('Opening calendar inventory does not include its anchor')
  const format = allHomesDateLabels(locale)
  // Without the reader's zone the frame marks no today in the header; the live grid marks the device's once it mounts.
  const columns = allHomesColumns(viewport.anchor, days, format, today)
  const { cellWidth, rowHeight, dayHeaderHeight } = allHomesGeometry(allHomesBreakpoints.wide, 1, p)
  const segments = inventory.segments ?? []
  const moved = new Set(segments.map(stay => stay.booking_id))
  const stays = [...inventory.bookings.filter(stay => !moved.has(stay.booking_id)), ...segments]
  const bars = staysInView(stays, columns, cellWidth)
  const title = Date.parse(viewport.anchor + 'T00:00:00Z')
  const destination = (to: string, day?: string) => {
    const link = new URL(to, url)
    if (day) link.searchParams.set('date', day)
    if (calendarOpensReservation(link, url)) link.search = url.search
    return esc(link.pathname + link.search)
  }
  const controls = (content: string, round = false, link?: { to: string; label: string }) => {
    const classes = `class="cf-control${round ? ' cf-round' : ''}"`
    return link ? `<a href="${destination(link.to)}" aria-label="${esc(link.label)}" ${classes}>${content}</a>` : `<span ${classes}>${content}</span>`
  }
  const arrowControls = `<div class="cf-date-controls">${controls(icon('chevron-left', 19))}${controls(esc(labels.today))}${controls(icon('chevron-right', 19))}</div>`
  const showViews = ((value as CatalogScreenDocument).filters?.filter(choice => choice.to).length ?? 0) > 1
  const header = `<div class="cf-header"><div class="cf-header-line"><div class="cf-period">
    <span class="cf-month"><span class="cf-compact">${esc(format.compactMonth.format(title))}</span><span class="cf-wide">${esc(format.month.format(title))}</span>${icon('chevron-down', 16)}</span>
    <div class="cf-wide">${arrowControls}</div></div><div class="cf-actions">
    ${showViews ? controls(icon('list', visual.headerButton.icon), true) : ''}
    ${document.add_stay_to ? controls(icon('plus', visual.headerButton.icon), true, { to: document.add_stay_to, label: labels.add_stay }) : ''}
    ${document.settings_to ? controls(icon('settings', visual.headerButton.icon), true, { to: document.settings_to, label: p.settings_label }) : ''}
    ${controls(icon('search', visual.headerButton.icon), true)}
    ${((value as CatalogScreenDocument).business_calendar?.location_filter?.choices.length ?? 0) > 1 ? controls(icon('sliders-horizontal', visual.headerButton.icon), true) : ''}</div></div><div class="cf-compact">${arrowControls}</div></div>`
  const dates = columns.map(day => `<div data-calendar-day="${day.date}" class="cf-date${day.today ? ' cf-today' : ''}">${text(day.weekday, 'cf-weekday')}${text(day.day, 'cf-number')}</div>`).join('')
  const rows = inventory.homes.map(row => {
    const { home } = row
    const homeToday = homeCalendarToday(localToday, home.timezone)
    const nights = new Map(row.nights.map(night => [night.date, night]))
    const homeBars = bars.get(home.product_id) ?? []
    const { parts, crowds } = barParts(homeBars, rowHeight)
    const cells = columns.map((day, index) => {
      const night = nights.get(day.date)
      if (!night) throw new Error('Opening calendar night missing for ' + day.date)
      const price = night.price_minor === null ? undefined : inventory.price_labels[home.currency]?.[night.price_minor]?.visible
      if (!night.booking_id && night.price_minor !== null && price === undefined) throw new Error('Opening calendar price label missing for ' + day.date)
      const { blocked, minimum, value } = nightWords(night, price, home.min_nights, labels)
      const covered = night.booking_id && homeBars.some(({ stay }) => stay.booking_id === night.booking_id && stay.check_in_date <= day.date && day.date < stay.check_out_date)
      const leaving = homeBars.find(bar => bar.endsHere && bar.stay.check_out_date === day.date)
      const inset = leaving ? leaving.right - index * cellWidth : 0
      const channel = night.channel?.state
      const selectable = calendarNightSelects(night, Boolean(row.night_editor))
      const tag = covered ? 'div' : selectable ? 'button' : 'a'
      const action = covered ? '' : selectable ? ' type="button" data-calendar-select aria-pressed="false"' : ` href="${destination(row.to, day.date)}"`
      return `<${tag}${action} data-calendar-night="${day.date}" class="cf-night${!covered && blocked ? ` cf-blocked${day.date === homeToday ? ' cf-today-ring' : ''}` : day.date === homeToday ? ' cf-today' : ''}"${inset > 0 ? ` style="padding-left:${px(inset)};padding-right:1px"` : ''}>${
        covered ? '' : (minimum && !blocked ? text(minimum, 'cf-minimum') : '') + (blocked ? price ? text(price, 'cf-struck') : '' : text(value, 'cf-amount'))
          + (channel === 'pending' || channel === 'needs_review' ? `<span class="cf-channel cf-${channel}">${icon(channel === 'pending' ? 'arrow-up' : 'triangle-alert', 12)}</span>` : '')
      }</${tag}>`
    }).join('')
    const reservations = homeBars.map(bar => {
      const sections = parts.get(bar.key)
      if (!sections?.length) return ''
      const named = sections.reduce((wide, part) => part.right - part.left > wide.right - wide.left ? part : wide)
      const stay = bar.stay
      const channel = stay.channel
      const name = stay.label
      // The live grid's rule (the caption staysInView decides from the days drawn): the initial under two, the first name from two, the channel's mark from three; an overbooked stay is marked at every span.
      const shown = bar.caption
      const caption = (image: string, inline: string) => {
        const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? 'var(--ink-text)' : 'var(--ink-secondary)'
        const foreground = channel && channel !== 'direct' ? 'var(--ink-on-scrim)' : 'var(--ink-background)'
        return shown.name ? `<div class="cf-caption">${stay.overbooked ? icon('triangle-alert', 12) : ''}${shown.mark ? image : ''}${text([name, stay.overbooked && labels.overbooked, !stay.dues?.length && stay.total_label, !inline && stay.status_label].filter(Boolean).join(' · '), 'cf-guest')}${inline}</div>`
          : `<div class="cf-caption cf-initial-caption">${stay.overbooked ? icon('triangle-alert', 12) : ''}<span class="cf-avatar" style="background:${foreground};color:${fill}">${esc(Array.from(name)[0]?.toLocaleUpperCase() ?? '')}</span></div>`
      }
      return sections.map((part, index) => {
        const width = part.right - part.left
        const { start, end } = reservationCorners(bar, part)
        const mark = Math.max(12, part.height - 8)
        const image = channel === 'booking_com' ? '<b>B.</b>' : channel ? `<img alt="" width="${mark}" height="${mark}" style="border-radius:${mark / 2}px" src="${channelImages[channel]}">` : ''
        const dues = (bar.dues ?? []).flatMap(due => {
          const from = Math.max(due.left, part.left), to = Math.min(due.right, part.right)
          return to > from ? [{ due, from, to, place: dueLabelPlace(due, sections, named, part, cellWidth) }] : []
        })
        const stripes = dues.map(({ due, from, to }) => `<span class="cf-due-stripes${due.owed ? ' cf-owed' : ''}" style="left:${px(from - part.left)};width:${px(to - from)}"></span>`).join('')
        const amount = (due: BarDue) => text(due.label, 'cf-due-label' + (due.owed ? ' cf-owed' : ''))
        const amounts = dues.map(({ due, place }) => place && 'left' in place ? `<span class="cf-due" style="left:${px(place.left - part.left)}">${amount(due)}</span>` : '').join('')
        const inline = dues.map(({ due, place }) => place && 'right' in place ? amount(due) : '').join('')
        const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? 'var(--ink-text)' : 'var(--ink-secondary)'
        const foreground = channel && channel !== 'direct' ? 'var(--ink-on-scrim)' : 'var(--ink-background)'
        return `<a class="cf-bar" href="${stay.to ? destination(stay.to) : destination(row.to, bar.day.date)}" aria-label="${esc([home.internal_name, bar.day.label, stay.accessibility_label, stay.overbooked && labels.overbooked].filter(Boolean).join(', '))}"${index ? ' tabindex="-1"' : ''} data-calendar-reservation="${esc(bar.key)}" style="left:${px(part.left)};top:${px(part.top)};width:${px(width)};height:${px(part.height)};border-radius:${start}px ${end}px ${end}px ${start}px;background:${fill};color:${foreground}">
          ${stripes}${part === named ? caption(image, inline) : ''}
          ${amounts}
        </a>`
      }).join('')
    }).join('')
    const counters = crowds.map(crowd => `<a href="${destination(row.to, columns[Math.min(columns.length - 1, Math.floor(crowd.at / cellWidth))]!.date)}" class="cf-bar cf-crowd" style="left:${px(crowd.left)};top:${px(crowd.top)};width:${px(crowd.right - crowd.left)};height:${px(crowd.height)}">+${crowd.count}</a>`).join('')
    const photo = home.photos[0]
    return `<div class="cf-row" data-calendar-home="${esc(home.product_id)}"><a href="${destination(row.to)}" class="cf-home${row.status_label ? ' cf-status' : ''}">
      <span class="cf-cover">${photo ? `<img alt="" src="${esc(photo.url)}">` : esc(home.internal_name.slice(0, 1).toUpperCase())}</span>
      <span class="cf-home-text">${text(home.internal_name, 'cf-name')}${row.status_label ? text(row.status_label, 'cf-status-label') : ''}
      ${text(labels.minimum_nights.replace('{value_1}', String(home.min_nights)), 'cf-minimum-label')}</span></a>
      <div class="cf-track">${cells}${reservations}${counters}</div></div>`
  }).join('')
  const compact = p.compact_home_column_width ?? p.home_column_width
  const rules = `
${root}[data-calendar-frame] .ds-content{cursor:progress}
${root}[data-calendar-frame]~#root{visibility:hidden}
${root}[data-calendar-fonts]>.dashboard-nav,${root}[data-calendar-fonts]>.ds-content{visibility:hidden}
${root} .cf-calendar{--cf-cell:${cellWidth}px;--cf-home:${compact}px;--cf-row:${rowHeight}px;--cf-control:${p.filter_control_height}px;align-self:stretch;flex:1;min-height:0;overflow:hidden}
${root} .cf-wide{display:none}
${root} .cf-header{${css(visual.header)}}
${root} .cf-header-line,${root} .cf-period,${root} .cf-actions,${root} .cf-date-controls{display:flex;flex-direction:row;align-items:center}
${root} .cf-header-line{gap:4px;justify-content:space-between}
${root} .cf-period{${css(visual.period)}}
${root} .cf-actions{${css(visual.headerActions)}}
${root} .cf-month{display:flex;align-items:center;${css(visual.monthButton)};${css(visual.month)};height:var(--cf-control)}
${root} .cf-header>.cf-compact{${css(visual.compactDates)}}
${root} .cf-date-controls{justify-content:center}
${root} .cf-control{display:flex;justify-content:center;align-items:center;min-height:var(--cf-control);min-width:var(--cf-control);${css(visual.control)};${css(visual.controlLabel)}}
${roundButtonRule}
${root} .cf-control svg,${root} .cf-month svg,${root} .cf-channel svg{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:2}
${root} .cf-row,${root} .cf-dates{display:flex;overflow:hidden;border-bottom:1px solid var(--ink-border)}
${root} .cf-row{height:var(--cf-row);content-visibility:auto;contain-intrinsic-height:${rowHeight - 1}px}
${root} .cf-dates{height:${dayHeaderHeight}px}
${root} .cf-dates>.cf-track{margin-left:var(--cf-home)}
${root} .cf-track{position:relative;display:flex;min-width:0;overflow:hidden;flex:1}
${root} .cf-date,${root} .cf-night{width:var(--cf-cell);flex:none;display:flex;flex-direction:column;border-left:1px solid var(--ink-border)}
${root} .cf-date{${css(visual.day)}}
${root} .cf-weekday{${css(visual.weekday)};color:var(--ink-secondary)}
${root} .cf-number{font-size:${visual.dayNumber.fontSize}px;font-weight:${visual.dayNumber.fontWeight};font-variant-numeric:tabular-nums}
${root} .cf-today{background:var(--ink-today-fill)}
${root} .cf-blocked{background:var(--ink-closed-fill)}
${root} .cf-today-ring{box-shadow:inset 0 0 0 2px var(--ink-accent)}
${root} .cf-home{width:var(--cf-home);display:flex;${css(visual.home)};${css(visual.compactHome)};flex:none}
${root} .cf-cover{display:flex;flex:none;background:var(--ink-border);${css(visual.cover)};${css(visual.compactCover)};${css(visual.coverInitial)}}
${root} .cf-cover img{width:100%;height:100%;object-fit:cover}
${root} .cf-home-text{flex:1;flex-shrink:1!important;min-width:0}
${root} .cf-name,${root} .cf-status-label,${root} .cf-minimum-label{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;-webkit-line-clamp:1}
${root} .cf-name{${css(visual.homeName)};-webkit-line-clamp:2}
${root} .cf-status .cf-minimum-label{display:none}
${root} .cf-status-label,${root} .cf-minimum-label{${css(visual.homeMinimum)};color:var(--ink-secondary)}
${root} .cf-status-label{-webkit-line-clamp:2}
${root} .cf-night{position:relative;justify-content:center;${css(visual.nightValue)};font-size:${visual.nightAmount.fontSize}px;text-align:center;font-variant-numeric:tabular-nums;color:var(--ink-secondary)}
${root} .cf-calendar a{text-decoration:none}
${root} .cf-home,${root} a.cf-control{color:inherit}
${root} button.cf-night{appearance:none;letter-spacing:inherit;padding-block:0;font-family:inherit;border-top:0;border-right:0;border-bottom:0;background:var(--ink-background)}
${root} button.cf-today{background:var(--ink-today-fill)}
${root} button.cf-blocked{background:var(--ink-closed-fill)}
${root} button.cf-night:is(:active,[aria-pressed="true"]){background:var(--ink-accent);color:var(--ink-background)}
${root} button.cf-night:is(:active,[aria-pressed="true"]) .cf-minimum{color:inherit}
${root} .cf-night>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${root} .cf-minimum{${css(visual.nightMinimum)};color:var(--ink-text)}
${root} .cf-struck{text-decoration:line-through}
${root} .cf-channel{${css(visual.channelMark)};display:flex}
${root} .cf-needs_review{color:var(--ink-accent)}
${root} .cf-bar{position:absolute;overflow:hidden;display:flex;align-items:center}
${root} .cf-caption{display:flex;${css(visual.reservationCaption)};${css(visual.reservationName)};width:100%}
${root} .cf-caption b{${css(visual.reservationInitial)}}
${root} .cf-caption img{object-fit:contain}
${root} .cf-caption span{white-space:nowrap}
${root} .cf-caption .cf-guest{min-width:0;flex-shrink:1;overflow:hidden;text-overflow:ellipsis}
${root} .cf-due-stripes{position:absolute;top:0;bottom:0;opacity:${visual.dueStripe.upcoming};background:repeating-linear-gradient(-45deg,currentColor 0 ${visual.dueStripe.band}px,transparent ${visual.dueStripe.band}px ${visual.dueStripe.band + visual.dueStripe.gap}px)}
${root} .cf-due-stripes.cf-owed{opacity:${visual.dueStripe.owed};color:var(--ink-accent)}
${root} .cf-due{display:flex;${css(visual.reservationDue)}}
${root} .cf-due-label{${css(visual.reservationDueLabel)};flex-shrink:0;white-space:nowrap;background:var(--ink-closed-fill);color:var(--ink-text)}
${root} .cf-due-label.cf-owed{background:var(--ink-accent);color:var(--ink-on-accent)}
${root} .cf-initial-caption{justify-content:center;padding:0}
${root} .cf-avatar{width:20px;height:20px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700}
${root} .cf-crowd{justify-content:center;border-radius:5px;background:var(--ink-secondary);color:var(--ink-background);font-size:12px;font-weight:600}
@media(min-width:${allHomesBreakpoints.compactFit}px){${root} .cf-calendar{--cf-home:min(${compact}px,calc(100dvw - ${allHomesBreakpoints.compactDays * cellWidth}px))}}
@media(min-width:${allHomesBreakpoints.wide}px){
  ${root} .cf-calendar{--cf-home:min(${p.home_column_width}px,round(down,${allHomesBreakpoints.wideHomeRatio * 100}dvw,1px))}
  ${root} .cf-wide{display:block}
  ${root} .cf-compact{display:none}
  ${root} .cf-dates{border-top:1px solid var(--ink-border)}
  ${root} .cf-home{${css(visual.home)};flex:none}
  ${root} .cf-cover{width:${visual.cover.width}px;height:${visual.cover.height}px}
  ${root} .cf-status .cf-minimum-label{display:-webkit-box}
  ${root} .cf-status-label{-webkit-line-clamp:1}
}
`
  return { css: `<style>${rules}</style>`, content: `<main class="cf-calendar" data-first-calendar>${header}<div class="cf-dates"><div class="cf-track">${dates}</div></div>${rows}</main>` }
}

/**
 * A year's first frame, drawn from the document the page carries: its header and twelve mini-months, three to a row on a phone and four on a
 * desktop window, with the live screen's sizes (yearVisual). It marks the document's today and none when the request named no zone.
 */
/** The header's round button, one rule for every calendar frame, as the live header's one RoundButton. */
const roundButtonRule = `${root} .cf-control.cf-round{display:flex;align-items:center;justify-content:center;background:var(--ink-border);border-radius:50%;padding:0;width:${visual.headerButton.size}px;height:${visual.headerButton.size}px;min-width:0;min-height:0}`

export function calendarYearFrame(value: unknown) {
  const doc = value as CatalogScreenDocument | null
  const year = doc?.year_grid
  const control = doc?.business_calendar
  if (!year || !control?.header) return undefined
  const button = (name: string) => `<span class="cf-control cf-round">${icon(name.replace(/^i-lucide-/, ''), visual.headerButton.icon)}</span>`
  const filters = [control.location_filter, control.kind_filter, control.assignee_filter].filter(filter => filter && filter.choices.length > 1)
  const actions = [
    doc.filters?.length ? button('layout-grid') : '',
    ...(doc.toolbar ?? []).filter(item => !item.replace && !item.append && item.icon && item.to).map(item => button(item.icon!)),
    control.search ? button('search') : '',
    filters.length || control.home_picker ? button('sliders-horizontal') : '',
  ].join('')
  const header = `<div class="cy-header"><span class="cy-title"><span class="cy-phone">${esc(control.header.short_period)}</span><span class="cy-wide">${esc(control.header.period)}</span>${icon('chevron-down', 18)}</span>
    <div class="cy-actions">${actions}</div></div>`
  const weekdays = year.weekdays.map(day => `<span>${esc(day)}</span>`).join('')
  const months = year.months.map(month => `<section class="cy-month"><a class="cy-label" href="${esc(month.to)}">${esc(month.label)}</a><div class="cy-weekdays" aria-hidden="true">${weekdays}</div><div class="cy-days">${
    yearMonthDays(month).map(day => {
      const today = day.in_month && day.date === year.today
      const classes = ['cy-day', !day.in_month && 'cy-out', day.unavailable && 'cy-blocked', today && 'cy-today'].filter(Boolean).join(' ')
      return `<a class="${classes}" href="${esc(yearDayAddress(year.day_to, day.date))}" aria-label="${esc(yearDayLabel(day.date, year.locale, day, year.labels))}"${today ? ' aria-current="date"' : ''}><span>${day.number}</span>${
        day.booked ? '<i></i>' : day.scheduled ? '<b></b>' : ''}</a>`
    }).join('')}</div></section>`).join('')
  const { day, booked, scheduled, weekday, monthLabel } = yearVisual
  const rules = `
${root} .cy-year{align-self:stretch;flex:1;min-height:0;overflow:hidden;padding:var(--ds-gutter);display:flex;flex-direction:column;gap:${yearVisual.monthGap}px;font-family:Poppins,sans-serif}
${root} .cy-year a{color:inherit;text-decoration:none}
${root} .cy-header{display:flex;align-items:center;gap:${visual.headerActions.gap}px}
${root} .cy-title{flex:1;min-width:0;display:flex;align-items:center;gap:5px;${css(visual.month)}}
${root} .cy-title svg,${root} .cf-round svg{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:2}
${root} .cy-actions{display:flex;gap:${visual.headerActions.gap}px}
${roundButtonRule}
${root} .cy-wide{display:none}
${root} .cy-months{display:grid;grid-template-columns:repeat(${yearVisual.columns.phone},minmax(0,1fr));column-gap:${yearVisual.monthGutter * 2}px;row-gap:${yearVisual.monthGap}px}
${root} .cy-month{display:flex;flex-direction:column;gap:${yearVisual.monthRowGap}px;min-width:0}
${root} .cy-label{min-height:${monthLabel.minHeight}px;display:flex;align-items:center;font-size:${monthLabel.fontSize}px;font-weight:${monthLabel.fontWeight}}
${root} .cy-weekdays,${root} .cy-days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}
${root} .cy-weekdays span{text-align:center;color:var(--ink-secondary);font-size:${weekday.fontSize}px;line-height:${weekday.lineHeight}px;padding-block:${weekday.paddingVertical}px}
${root} .cy-day{position:relative;height:${day.height}px;display:flex;justify-content:center;border-radius:${day.cellRadius}px}
${root} .cy-day span{width:${day.number}px;height:${day.number}px;border-radius:${day.radius}px;display:flex;align-items:center;justify-content:center;font-size:${day.fontSize}px}
${root} .cy-out{color:var(--ink-secondary)}
${root} .cy-blocked{background:var(--ink-closed-fill)}
${root} .cy-blocked span{text-decoration:line-through}
${root} .cy-today span{background:var(--ink-accent);color:var(--ink-on-scrim);font-weight:600}
${root} .cy-day i{position:absolute;left:0;right:0;top:${booked.top}px;height:${booked.height}px;background:var(--ink-accent)}
${root} .cy-day b{position:absolute;top:${scheduled.top}px;width:${scheduled.size}px;height:${scheduled.size}px;border-radius:50%;background:var(--ink-accent)}
@media ${dashboardWidthQueries.md}{${root} .cy-phone{display:none}${root} .cy-wide{display:inline}}
@media (min-width:${yearVisual.desktopWidth}px){${root} .cy-months{grid-template-columns:repeat(${yearVisual.columns.desktop},minmax(0,1fr))}}
`
  return { css: `<style>${rules}</style>`, content: `<main class="cy-year" aria-hidden="true" inert>${header}<div class="cy-months">${months}</div></main>` }
}
