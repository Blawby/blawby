export const dashboardFrameId = 'dashboard-static-frame'
export const dashboardFrameCommit = 'dashboard-frame-commit'

export function finishDashboardFrame(ready?: 'calendar' | 'failure') {
  if (typeof document === 'undefined') return
  const frame = document.getElementById(dashboardFrameId)
  if (!frame || (frame.hasAttribute('data-calendar-frame') && !ready)) return
  frame.remove()
  window.dispatchEvent(new Event(dashboardFrameCommit))
}
