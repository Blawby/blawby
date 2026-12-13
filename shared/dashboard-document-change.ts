/** A write names the documents it changes. The writer takes its response or reloads its own document. */
export interface DocumentChange {
  documents: readonly string[]
  writer?: symbol
}

function identity(path: string): string {
  const url = new URL(path, 'https://dashboard.local')
  const query = url.searchParams
  if (url.pathname === '/api/dashboard/catalog' && ['booking', 'purchase', 'tasks'].includes(query.get('view') ?? '')) {
    return JSON.stringify([url.pathname, query.get('org'), query.get('view'), query.get('booking'), query.get('task_id')])
  }
  if (url.pathname === '/api/dashboard/bookings/calendar') {
    return JSON.stringify([url.pathname, query.get('path')?.split('/').slice(0, 4).join('/')])
  }
  if (url.pathname === '/api/messages' || /^\/api\/messages\/[^/]+\/screen$/.test(url.pathname)
    || url.pathname === '/api/dashboard/today' || url.pathname === '/api/account/today') {
    return JSON.stringify([url.pathname, query.get('org'), query.get('scope')])
  }
  return path
}

export function affectedDocument(scope: DocumentChange, path: string): boolean {
  const key = identity(path)
  return scope.documents.some(document => identity(document) === key)
}
