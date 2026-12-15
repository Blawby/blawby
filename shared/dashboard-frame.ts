export const dashboardFrameId = 'dashboard-static-frame'
export const dashboardFrameCommit = 'dashboard-frame-commit'

export function finishDashboardFrame() {
  if (typeof document === 'undefined') return
  const frame = document.getElementById(dashboardFrameId)
  if (!frame) return
  frame.remove()
  window.dispatchEvent(new Event(dashboardFrameCommit))
}
