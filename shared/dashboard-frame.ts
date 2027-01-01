export const dashboardFrameId = 'dashboard-static-frame'
export const dashboardFrameCommit = 'dashboard-frame-commit'
export const dashboardFrameFonts = 'data-frame-fonts'
export const calendarFrameVisible = 'dashboard-calendar-frame-visible'
export const calendarFramePressEnd = 'dashboard-calendar-frame-press-end'

export function takeCalendarFrameNight() {
  const night = document.getElementById(dashboardFrameId)?.querySelector<HTMLElement>('[data-calendar-select][aria-pressed="true"]')
  if (!night) return
  night.setAttribute('aria-pressed', 'false')
  const home = night.closest<HTMLElement>('[data-calendar-home]')?.dataset.calendarHome
  const date = night.dataset.calendarNight
  if (home && date) return { home, date }
}

export function finishDashboardFrame(ready?: 'calendar' | 'failure') {
  if (typeof document === 'undefined') return
  const frame = document.getElementById(dashboardFrameId)
  if (!frame || (frame.hasAttribute('data-calendar-frame') && !ready)) return
  const commit = () => {
    if (!frame.isConnected) return
    frame.remove()
    window.dispatchEvent(new Event(dashboardFrameCommit))
  }
  if (!ready && frame.hasAttribute(dashboardFrameFonts)) void document.fonts.ready.then(commit)
  else commit()
}
