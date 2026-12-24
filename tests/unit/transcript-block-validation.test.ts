import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateContentBlockData } from '../../utils/tenant-page-block-validation.ts'

test('a stored transcript carries its text; an empty one is refused', () => {
  for (const data of [{}, { markdown: '' }, { markdown: '   ' }, { markdown: null }, { label: 'Read it', markdown: '\n' }]) {
    assert.throws(() => validateContentBlockData('transcript', data), /transcript\.markdown is required/)
  }
  assert.throws(() => validateContentBlockData('transcript', { markdown: 'Hello.', label: 3 }), /transcript\.label must be a string/)
  const data = { label: null, markdown: '**Paul:** Hello.' }
  assert.deepEqual(validateContentBlockData('transcript', data), data)
})
