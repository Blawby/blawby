import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogRequestBody } from '../../shared/catalog-form-request.ts'
import type { CatalogField } from '../../shared/catalog-screen.ts'

const uploaded = { key: 'blocks.0.data.upload_date', label: 'Upload date', kind: 'date', value: '2026-11-01', keep_stored: true, today: '2026-12-20' } as CatalogField
const base = { blocks: [{ type: 'video', data: { url: 'https://youtu.be/abc123DEF45', title: 'Walkthrough', upload_date: '2026-11-01T09:30:00+07:00' } }] }

test('a video saved with its date untouched keeps the stored time and offset, and a changed date is sent as picked', () => {
  const untouched = catalogRequestBody(base, [uploaded], [{ key: uploaded.key, value: '2026-11-01' }], { [uploaded.key]: '2026-11-01' })
  assert.equal((untouched.blocks as Array<{ data: { upload_date: string } }>)[0]!.data.upload_date, '2026-11-01T09:30:00+07:00')
  const changed = catalogRequestBody(base, [uploaded], [{ key: uploaded.key, value: '2026-11-02' }], { [uploaded.key]: '2026-11-02' })
  assert.equal((changed.blocks as Array<{ data: { upload_date: string } }>)[0]!.data.upload_date, '2026-11-02')
})
