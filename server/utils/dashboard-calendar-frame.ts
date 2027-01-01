import { homeCalendarToday } from '~/shared/business-calendar'
import icons from '#dashboard-frame-icons'
import { allHomesBreakpoints, allHomesColumns, allHomesDateLabels, allHomesGeometry, allHomesVisual as visual, barStretches, calendarHomeTo, calendarNightSelects, calendarOpensReservation, homeMinimumLabel, nightWords, reservationCorners, stayLanes, staysInView, type BarStretch } from '~/shared/all-homes-layout'
import { calendarDayOffset } from '~/shared/calendar-date'
import type { CalendarStay } from '~/shared/home-calendar-viewport'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardFrameId } from '~/shared/dashboard-frame'
import { calendarHomesOperation } from '~/shared/dashboard-first-paint'
import { escapeDashboardHtml as esc } from '~/shared/dashboard-web-nav'
import { STAY_CHANNEL_MARKS, type StayChannel } from '~/shared/stay-channels'
import { dashboardWidthQueries } from '~/shared/dashboard-web-css'
import { dashboardHeaderButton } from '~/shared/dashboard-presentation'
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

function channelMark(channel: StayChannel) {
  const mark = STAY_CHANNEL_MARKS[channel]
  if ('letters' in mark) return `<b>${mark.letters}</b>`
  if ('picture' in mark) return `<img alt="" src="${mark.picture}">`
  return `<svg class="cf-filled" width="${visual.reservation.mark}" height="${visual.reservation.mark}" viewBox="0 0 24 24"><path d="${mark.glyph}"/></svg>`
}

/** A stretch of a stay's bar, as the live grid's ReservationBar draws it. */
function barStretch({ left, right, state, amount, anatomy, room, amountWidth }: BarStretch, partLeft: number, stay: CalendarStay) {
  const size = visual.reservation.icon
  const width = right - left
  const opacity = (needed: number) => `clamp(0,calc(1 + tan(atan2(calc(var(--cf-visible) - ${px(needed)}),1px))),1)`
  const visible = `--cf-visible:clamp(0px,calc(100cqw - ${px(left)}),${px(width)})`
  const travel = anatomy.status && !anatomy.alone ? Math.max(0, width - room.status) : 0
  const paymentOffset = `clamp(${px(-travel)},calc(100cqw - ${px(right)}),0px)`
  const name = anatomy.name === 'name' ? text(stay.label, 'cf-guest') : anatomy.name ? `<span class="cf-avatar">${text(Array.from(stay.label)[0]?.toLocaleUpperCase() ?? '', 'cf-initial')}</span>` : ''
  const caption = `${anatomy.alert ? icon('triangle-alert', size) : ''}${anatomy.mark ? channelMark(stay.channel!) : ''}${name}${
    anatomy.guests ? `<span class="cf-pair" style="opacity:${opacity(room.guests)}">${icon('users', size)}${text(String(stay.adults + stay.children), 'cf-figure')}</span>` : ''}`
  const payment = anatomy.status ? `<span class="cf-end"><span class="cf-pair cf-payment">${icon(state === 'overdue' ? 'circle-alert' : 'clock', size)}${anatomy.amount ? text(amount!, 'cf-figure') : ''}</span></span>` : ''
  const paymentStyle = anatomy.status
    ? `;--cf-priced:${opacity(room.amount)};--cf-payment-offset:calc(${paymentOffset} + (1 - var(--cf-priced)) * ${px(amountWidth)})` : ''
  return `<span class="cf-stretch cf-${state}${anatomy.alone ? ' cf-alone' : ''}" style="left:${px(left - partLeft)};width:${px(width)};${visible}${paymentStyle}">${caption ? `<span class="cf-caption">${caption}</span>` : ''}${payment}</span>`
}

/** Paint only the calendar inventory carried by the opening document. CSS selects the width and clips the track and homes to the viewport. */
export function calendarFrame(value: unknown, url: URL) {
  const operation = calendarHomesOperation(value)
  if (!operation?.scope) return undefined
  const { all_homes: document, all_homes_window: inventory } = operation.scope
  // A calendar opened at one home starts at that home's row, which the live grid finds.
  if (!inventory.homes.length || document.search || url.searchParams.has('product_id')) return undefined
  const { presentation: p, labels, locale, today, viewport, today_by_timezone: localToday } = document
  const days = calendarDayOffset(viewport.anchor, inventory.to)
  if (days < 1 || viewport.anchor < inventory.from) throw new Error('Opening calendar inventory does not include its anchor')
  const format = allHomesDateLabels(locale)
  const columns = allHomesColumns(viewport.anchor, days, format, today)
  const { cellWidth, rowHeight, dayHeaderHeight } = allHomesGeometry(allHomesBreakpoints.wide, 1, p)
  const segments = inventory.segments ?? []
  const moved = new Set(segments.map(stay => stay.booking_id))
  const stays = [...inventory.bookings.filter(stay => !moved.has(stay.booking_id)), ...segments]
  const bars = staysInView(stays, stayLanes(stays), columns, cellWidth, rowHeight)
  const title = Date.parse(viewport.anchor + 'T00:00:00Z')
  const destination = (to: string) => {
    const link = new URL(to, url)
    if (calendarOpensReservation(link, url)) link.search = url.search
    return esc(link.pathname + link.search)
  }
  const controls = (content: string, round = false, link?: { to: string; label: string }) => {
    const classes = `class="cf-control${round ? ' cf-round' : ''}"`
    return link ? `<a href="${destination(link.to)}" aria-label="${esc(link.label)}" ${classes}>${content}</a>` : `<span ${classes}>${content}</span>`
  }
  const arrowControls = `<div class="cf-date-controls">${controls(icon('chevron-left', 19))}${controls(esc(labels.today))}${controls(icon('chevron-right', 19))}</div>`
  const { filters, toolbar } = value as CatalogScreenDocument
  const header = `<div class="cf-header"><div class="cf-header-line"><div class="cf-period">
    <span class="cf-month"><span class="cf-compact">${esc(format.compactMonth.format(title))}</span><span class="cf-wide">${esc(format.month.format(title))}</span>${icon('chevron-down', 16)}</span>
    <div class="cf-wide">${arrowControls}</div></div><div class="cf-actions">
    ${filters?.length ? controls(icon('list', dashboardHeaderButton.icon), true) : ''}
    ${document.add_stay_to ? controls(icon('plus', dashboardHeaderButton.icon), true, { to: document.add_stay_to, label: labels.add_stay }) : ''}
    ${(toolbar ?? []).map(item => item.icon && item.to ? controls(icon(item.icon.replace('i-lucide-', ''), dashboardHeaderButton.icon), true, { to: item.to, label: item.label }) : '').join('')}
    ${document.settings_to ? controls(icon('settings', dashboardHeaderButton.icon), true, { to: document.settings_to, label: p.settings_label }) : ''}
    ${controls(icon('search', dashboardHeaderButton.icon), true)}</div></div><div class="cf-compact">${arrowControls}</div></div>`
  const dates = columns.map(day => `<div data-calendar-day="${day.date}" class="cf-date${day.today ? ' cf-today' : ''}">${text(day.weekday, 'cf-weekday')}${text(day.day, 'cf-number')}</div>`).join('')
  const rows = inventory.homes.map(row => {
    const { home } = row
    const homeToday = homeCalendarToday(localToday, home.timezone)
    const nights = new Map(row.nights.map(night => [night.date, night]))
    const { bars: homeBars, crowds } = bars.get(home.product_id) ?? { bars: [], crowds: [] }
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
      const selectable = calendarNightSelects(night, Boolean(row.night_editor), homeToday)
      const tag = !covered && selectable ? 'button' : 'div'
      const action = tag === 'button' ? ' type="button" data-calendar-select aria-pressed="false"' : ''
      return `<${tag}${action} data-calendar-night="${day.date}" class="cf-night${day.date < homeToday ? ' cf-past' : ''}${!covered && blocked ? ` cf-blocked${day.date === homeToday ? ' cf-today-ring' : ''}` : day.date === homeToday ? ' cf-today' : ''}"${inset > 0 ? ` style="padding-left:${px(inset)};padding-right:1px"` : ''}>${
        covered ? '' : (minimum && !blocked ? text(minimum, 'cf-minimum') : '') + (blocked ? price ? text(price, 'cf-struck') : '' : text(value, 'cf-amount'))
          + (channel === 'pending' || channel === 'needs_review' ? `<span class="cf-channel cf-${channel}">${icon(channel === 'pending' ? 'arrow-up' : 'triangle-alert', 12)}</span>` : '')
      }</${tag}>`
    }).join('')
    const reservations = homeBars.map(bar => {
      const { stay } = bar
      const stretches = barStretches(bar)
      return bar.parts.map((part, index) => {
        const { start, end } = reservationCorners(bar, part)
        const tag = stay.to ? 'a' : 'div'
        return `<${tag} class="cf-bar"${stay.to ? ` href="${destination(stay.to)}"` : ' role="img"'} aria-label="${esc([home.internal_name, bar.day.label, stay.accessibility_label, stay.overbooked && labels.overbooked].filter(Boolean).join(', '))}"${index ? ' tabindex="-1"' : ''} data-calendar-reservation="${esc(bar.key)}" style="left:${px(part.left)};top:${px(part.top)};width:${px(part.right - part.left)};height:${px(part.height)};border-radius:${start}px ${end}px ${end}px ${start}px">${
          stretches[index]!.map(stretch => barStretch(stretch, part.left, stay)).join('')}</${tag}>`
      }).join('')
    }).join('')
    const counters = crowds.map(crowd => `<div class="cf-bar cf-crowd" style="left:${px(crowd.left)};top:${px(crowd.top)};width:${px(crowd.right - crowd.left)};height:${px(crowd.height)}">+${crowd.count}</div>`).join('')
    const photo = home.photos[0]
    const minimum = homeMinimumLabel(labels.minimum_nights, home.min_nights)
    const name = row.to ? `a href="${destination(calendarHomeTo(row.to, document.settings_to))}"` : 'div role="group"'
    return `<div class="cf-row" data-calendar-home="${esc(home.product_id)}"><${name} class="cf-home" aria-label="${esc(home.internal_name)}"${minimum ? ` aria-description="${esc(minimum)}"` : ''}>
      <span class="cf-cover">${photo ? `<img alt="" src="${esc(photo.url)}">` : esc(home.internal_name.slice(0, 1).toUpperCase())}</span>
      <span class="cf-home-text">${text(home.internal_name, 'cf-name')}${minimum ? text(minimum, 'cf-minimum-label') : ''}</span></${row.to ? 'a' : 'div'}>
      <div class="cf-track">${cells}${reservations}${counters}</div></div>`
  }).join('')
  const compact = p.compact_home_column_width ?? p.home_column_width
  const bar = visual.reservation
  const rules = `
${root}[data-calendar-frame] .ds-content{cursor:progress}
${root}[data-calendar-frame]~#root{visibility:hidden}
${root}[data-calendar-fonts]>.dashboard-nav,${root}[data-calendar-fonts]>.ds-content{visibility:hidden}
${root} .cf-calendar{--cf-cell:${cellWidth}px;--cf-home:${compact}px;--cf-row:${rowHeight}px;--cf-control:${p.filter_control_height}px;align-self:stretch;flex:1;min-height:0;overflow:hidden}
${root} .cf-wide{display:none}
${root} .cf-header{${css(visual.header)}}
${root} .cf-header-line,${root} .cf-period,${root} .cf-actions{display:flex;flex-direction:row;align-items:center}
${root} .cf-header-line{gap:4px;justify-content:space-between}
${root} .cf-period{${css(visual.period)}}
${root} .cf-actions{${css(visual.headerActions)}}
${root} .cf-month{display:flex;align-items:center;${css(visual.monthButton)};${css(visual.month)};height:var(--cf-control)}
${root} .cf-header>.cf-compact{display:flex;${css(visual.compactDates)}}
${root} .cf-date-controls{display:flex;${css(visual.dateControls)}}
${root} .cf-control{display:flex;justify-content:center;align-items:center;min-height:var(--cf-control);min-width:var(--cf-control);${css(visual.control)};${css(visual.controlLabel)}}
${roundButtonRule}
${root} .cf-control svg,${root} .cf-month svg,${root} .cf-channel svg{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:2}
${root} .cf-row,${root} .cf-dates{display:flex;overflow:hidden;border-bottom:1px solid var(--ink-border)}
${root} .cf-row{height:var(--cf-row);content-visibility:auto;contain-intrinsic-height:${rowHeight - 1}px}
${root} .cf-dates{height:${dayHeaderHeight}px}
${root} .cf-dates>.cf-track{margin-left:var(--cf-home)}
${root} .cf-track{position:relative;display:flex;min-width:0;overflow:hidden;flex:1}
${root} .cf-row>.cf-track{container-type:inline-size}
${root} .cf-date,${root} .cf-night{width:var(--cf-cell);flex:none;display:flex;flex-direction:column;border-left:1px solid var(--ink-border)}
${root} .cf-date{${css(visual.day)}}
${root} .cf-weekday{${css(visual.weekday)};color:var(--ink-secondary)}
${root} .cf-number{font-size:${visual.dayNumber.fontSize}px;font-weight:${visual.dayNumber.fontWeight};font-variant-numeric:tabular-nums}
${root} .cf-today{background:var(--ink-today-fill)}
${root} .cf-past{opacity:.45}
${root} .cf-blocked{background:var(--ink-closed-fill)}
${root} .cf-today-ring{box-shadow:inset 0 0 0 2px var(--ink-accent)}
${root} .cf-home{width:var(--cf-home);display:flex;${css(visual.home)};${css(visual.compactHome)};flex:none}
${root} .cf-cover{display:flex;flex:none;background:var(--ink-border);${css(visual.cover)};${css(visual.compactCover)};${css(visual.coverInitial)}}
${root} .cf-cover img{width:100%;height:100%;object-fit:cover}
${root} .cf-home-text{flex:1;flex-shrink:1!important;min-width:0}
${root} .cf-name,${root} .cf-minimum-label{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${root} .cf-name{${css(visual.homeName)};min-width:0}
${root} .cf-minimum-label{${css(visual.homeMinimum)};color:var(--ink-secondary)}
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
${root} .cf-bar{position:absolute;overflow:clip}
${root} .cf-stretch{position:absolute;top:0;bottom:0;display:flex;align-items:center;white-space:nowrap}
${(['unknown', 'paid', 'upcoming', 'overdue'] as const).map(state => `${root} .cf-${state}{--cf-fill:var(--ink-bar-${state}-fill);background:var(--cf-fill);color:var(--ink-bar-${state}-ink)}`).join('\n')}
${root} .cf-alone{justify-content:center}
${root} .cf-stretch svg{flex:none;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:2}
${root} .cf-stretch svg.cf-filled{fill:currentColor;stroke:none}
${root} .cf-caption,${root} .cf-pair{display:flex;align-items:center;gap:${bar.gap}px}
${root} .cf-caption{min-width:0;padding-left:${bar.padding}px}
${root} .cf-alone .cf-caption{padding:0}
${root} .cf-caption>*,${root} .cf-pair{flex-shrink:0}
${root} .cf-caption>.cf-guest{${css(bar.name)};min-width:0;flex-shrink:1;overflow:hidden;text-overflow:ellipsis}
${root} .cf-figure{${css(bar.figure)}}
${root} .cf-caption b{width:${bar.mark}px;text-align:center;font-size:13px;font-weight:700}
${root} .cf-caption img{width:${bar.mark}px;height:${bar.mark}px;border-radius:${bar.mark / 2}px;object-fit:contain}
/* The payment stays in view, beside the caption, while its end is past the last date on screen. */
${root} .cf-end{display:flex;flex:1 0 auto;align-self:stretch}
${root} .cf-payment{margin-left:auto;padding-left:${bar.gap}px;padding-right:${bar.padding}px;background:var(--cf-fill);transform:translateX(var(--cf-payment-offset))}
${root} .cf-payment .cf-figure{opacity:var(--cf-priced)}
${root} .cf-alone .cf-end{flex:none}
${root} .cf-alone .cf-payment{margin:0;padding:0;transform:none}
${root} .cf-avatar{width:${bar.initial}px;height:${bar.initial}px;border-radius:${bar.initial / 2}px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;background:currentColor}
${root} .cf-initial{color:var(--cf-fill)}
${root} .cf-crowd{display:flex;align-items:center;justify-content:center;border-radius:5px;background:var(--ink-secondary);color:var(--ink-background);font-size:12px;font-weight:600}
@media(min-width:${allHomesBreakpoints.compactFit}px){${root} .cf-calendar{--cf-home:min(${compact}px,calc(100dvw - ${allHomesBreakpoints.compactDays * cellWidth}px))}}
@media(min-width:${allHomesBreakpoints.wide}px){
  ${root} .cf-calendar{--cf-home:min(${p.home_column_width}px,round(down,${allHomesBreakpoints.wideHomeRatio * 100}dvw,1px))}
  ${root} .cf-wide{display:block}
  ${root} .cf-compact,${root} .cf-header>.cf-compact{display:none}
  ${root} .cf-dates{border-top:1px solid var(--ink-border)}
  ${root} .cf-home{${css(visual.home)};flex:none}
  ${root} .cf-cover{width:${visual.cover.width}px;height:${visual.cover.height}px}
}
`
  return { css: `<style>${rules}</style>`, content: `<main class="cf-calendar" data-first-calendar>${header}<div class="cf-dates"><div class="cf-track">${dates}</div></div>${rows}</main>` }
}

/**
 * A year's first frame, drawn from the document the page carries: its header and twelve mini-months, three to a row on a phone and four on a
 * desktop window, with the live screen's sizes (yearVisual). It marks the document's today.
 */
/** The header's round button, one rule for every calendar frame, as the live header's one RoundButton. */
const roundButtonRule = `${root} .cf-control.cf-round{display:flex;align-items:center;justify-content:center;background:var(--ink-border);border-radius:50%;padding:0;width:${dashboardHeaderButton.size}px;height:${dashboardHeaderButton.size}px;min-width:0;min-height:0}`

export function calendarYearFrame(value: unknown) {
  const doc = value as CatalogScreenDocument | null
  const year = doc?.year_grid
  const control = doc?.business_calendar
  if (!year || !control?.header) return undefined
  const button = (name: string) => `<span class="cf-control cf-round">${icon(name.replace(/^i-lucide-/, ''), dashboardHeaderButton.icon)}</span>`
  const filters = [control.location_filter, control.kind_filter, control.assignee_filter].filter(filter => filter && filter.choices.length > 1)
  const actions = [
    doc.filters?.length ? button('layout-grid') : '',
    ...(doc.toolbar ?? []).filter(item => !item.replace && !item.append && item.icon && item.to).map(item => button(item.icon!)),
    control.search ? button('search') : '',
    filters.length ? button('sliders-horizontal') : '',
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
