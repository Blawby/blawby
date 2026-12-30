import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyClears, catalogRequestBody } from '../../shared/catalog-form-request.ts'
import type { CatalogField } from '../../shared/catalog-screen.ts'
import { addressFields } from '../../server/utils/address-fields.ts'

const uploaded = { key: 'blocks.0.data.upload_date', label: 'Upload date', kind: 'date', value: '2026-11-01', keep_stored: true, today: '2026-12-20' } as CatalogField
const base = { blocks: [{ type: 'video', data: { url: 'https://youtu.be/abc123DEF45', title: 'Walkthrough', upload_date: '2026-11-01T09:30:00+07:00' } }] }

test('a video saved with its date untouched keeps the stored time and offset, and a changed date is sent as picked', () => {
  const untouched = catalogRequestBody(base, [uploaded], [{ key: uploaded.key, value: '2026-11-01' }], { [uploaded.key]: '2026-11-01' })
  assert.equal((untouched.blocks as Array<{ data: { upload_date: string } }>)[0]!.data.upload_date, '2026-11-01T09:30:00+07:00')
  const changed = catalogRequestBody(base, [uploaded], [{ key: uploaded.key, value: '2026-11-02' }], { [uploaded.key]: '2026-11-02' })
  assert.equal((changed.blocks as Array<{ data: { upload_date: string } }>)[0]!.data.upload_date, '2026-11-02')
})

test('an address edited by hand is not the business listing it was imported from, whichever part changed', () => {
  const [search, ...parts] = addressFields('en', {
    keys: { country: 'country', line: at => `line.${at}`, sublocality: 'sublocality', city: 'city', region: 'region', postal_code: 'postal_code' },
    value: { country: 'US', lines: ['1 Mall Road'], city: 'Santa Monica', region: 'California', postal_code: '90401' }, required: [], confirm: true, targets: { place_id: 'place_id' },
  })
  assert.equal(search!.place!.purpose, 'address')
  const fields = [...parts, { key: 'place_id', label: '', kind: 'text', value: 'mall' } as CatalogField]
  const saved = (field: CatalogField) => field.value
  const draft = Object.fromEntries(fields.map(field => [field.key, field.value]))
  for (const part of parts) {
    assert.equal(applyClears(fields, part, { ...draft, [part.key]: 'edited' }, saved).values.place_id, '', part.key)
    // Put back as it was, it is that listing's address again.
    assert.equal(applyClears(fields, part, { ...draft, place_id: '' }, saved).values.place_id, 'mall', part.key)
  }
})
