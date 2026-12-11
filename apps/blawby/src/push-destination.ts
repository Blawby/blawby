import { resolveDashboardLevels } from '../../../shared/dashboard-route'
import { bookingEditorPath, guestConversationPath } from '../../../shared/messages-contract'

export interface PushWorkspace { id: string; slug: string }

function required(data: Record<string, unknown>, key: string): string {
  const value = data[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`The notification has no valid ${key}.`)
  return value
}

function recordId(data: Record<string, unknown>, key: string): string {
  const id = required(data, key)
  if (id === '.' || id === '..' || id.includes('/') || id.includes('\\') || id !== id.trim()) {
    throw new Error(`The notification has no valid ${key}.`)
  }
  return id
}

export function pushDestination(data: Record<string, unknown>, userId: string, workspaces: readonly PushWorkspace[], platformUrl: string): string {
  if (required(data, 'user_id') !== userId) throw new Error('This notification belongs to another account.')
  const workspaceId = required(data, 'organization_id')
  const workspace = workspaces.find(({ id }) => id === workspaceId)
  if (!workspace) throw new Error('You no longer have access to this notification’s workspace.')

  let path: string
  switch (required(data, 'kind')) {
    case 'guest':
    case 'team':
      path = guestConversationPath(workspace.slug, recordId(data, 'conversation_id'))
      break
    case 'stay':
      path = bookingEditorPath(workspace.slug, recordId(data, 'booking_id'))
      break
    case 'task':
      path = `/dashboard/${encodeURIComponent(workspace.slug)}/tasks/${encodeURIComponent(recordId(data, 'task_id'))}`
      break
    case 'link': {
      const url = new URL(required(data, 'url'))
      if (url.origin !== new URL(platformUrl).origin || url.username || url.password || url.hash) {
        throw new Error('The notification link is not a Blawby dashboard destination.')
      }
      path = url.pathname + url.search
      break
    }
    default:
      throw new Error('This notification has an unsupported destination.')
  }
  const root = `/dashboard/${encodeURIComponent(workspace.slug)}`
  const url = new URL(path, platformUrl)
  if (!url.pathname.startsWith(`${root}/`) || url.pathname.replace(/\/+$/, '') === root || !resolveDashboardLevels(path).length) {
    throw new Error('The notification does not name a screen in this workspace.')
  }
  return path
}
