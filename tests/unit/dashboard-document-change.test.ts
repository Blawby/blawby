import assert from 'node:assert/strict'
import test from 'node:test'
import { createDocuments } from '../../apps/dashboard/src/shell/documents.ts'

test('a pane waiting for a stale prefetch joins one post-write read', async () => {
  const task = '/api/dashboard/catalog?org=fixture&view=tasks&task_id=task&leaf=task'
  const edit = '/api/dashboard/catalog?org=fixture&view=tasks&task_id=task&leaf=edit'
  const inbox = '/api/messages?org=fixture&view=screen'
  const opened = Promise.withResolvers<{ status: string }>()
  const refreshed = Promise.withResolvers<{ status: string }>()
  const reads: string[] = []
  const store = createDocuments(() => path => {
    reads.push(path)
    if (path === inbox) return Promise.resolve({ unread: false })
    return reads.filter(path => path === task).length === 1 ? opened.promise : refreshed.promise
  })
  await store.prefetch(inbox, 1000)
  const prefetch = store.prefetch(task, 1000)
  const pane = store.arriving(task, 1000)
  assert.ok(pane)
  store.invalidate({ documents: [edit] })
  const otherPane = store.read(task)
  refreshed.resolve({ status: 'done' })
  assert.deepEqual(await pane, { status: 'done' })
  assert.deepEqual(await otherPane, { status: 'done' })
  opened.resolve({ status: 'open' })
  assert.equal(await prefetch, undefined)
  assert.equal(store.held(task), undefined)
  assert.deepEqual(store.held(inbox), { unread: false })
  assert.deepEqual(reads, [inbox, task, task])
})
