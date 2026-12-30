import type { DashboardDocumentReference } from './dashboard-presentation'

export const taskCollectionPath = (organizationId: string) => `/api/organizations/${encodeURIComponent(organizationId)}/tasks`

export function taskFormReference(organizationId: string, range: 'today' | 'upcoming', sourceMessageId?: string): DashboardDocumentReference {
  const query = new URLSearchParams({ range })
  if (sourceMessageId) query.set('source_message_id', sourceMessageId)
  return { kind: 'catalog_screen', endpoint: taskCollectionPath(organizationId) + '/form?' + query }
}

export function taskFormReturnPath(slug: string, range: 'today' | 'upcoming') {
  return `/dashboard/${encodeURIComponent(slug)}${range === 'upcoming' ? '?range=upcoming' : ''}`
}
