import assert from 'node:assert/strict'
import test from 'node:test'
import { preserveOmittedBlockMedia } from '../../server/utils/content/pages.ts'
import type { TenantPageBlock } from '../../utils/tenant-page-blocks.ts'

// Regression coverage for the tenant-page block-media preservation boundary
// the audit confirmed is already correct: a text-only update (a block payload
// with no `media` key at all) must keep that block's existing media, while an
// explicit `media: []` (the key present, deliberately empty) must clear it.
test('preserveOmittedBlockMedia restores existing media only when the key is entirely absent', () => {
  const existingBlocks: TenantPageBlock[] = [
    {
      id: 'hero-1',
      type: 'hero',
      position: 0,
      data: {},
      media: [{ asset_id: 'asset-1', slot: 'media', sort_order: 0 }],
    },
  ]

  const textOnlyUpdate = preserveOmittedBlockMedia(
    [{ id: 'hero-1', type: 'hero', data: { alt: 'Updated copy' } }],
    existingBlocks,
  )
  assert.deepEqual(textOnlyUpdate, [
    { id: 'hero-1', type: 'hero', data: { alt: 'Updated copy' }, media: [{ asset_id: 'asset-1', slot: 'media', sort_order: 0 }] },
  ])

  const explicitClear = preserveOmittedBlockMedia(
    [{ id: 'hero-1', type: 'hero', data: { alt: 'Updated copy' }, media: [] }],
    existingBlocks,
  )
  assert.deepEqual(explicitClear, [
    { id: 'hero-1', type: 'hero', data: { alt: 'Updated copy' }, media: [] },
  ])

  const result = preserveOmittedBlockMedia(
    [{ id: 'new-block', type: 'markdown', data: { markdown: 'Hello' } }],
    [],
  )
  assert.deepEqual(result, [{ id: 'new-block', type: 'markdown', data: { markdown: 'Hello' } }])
})

// A business's Hero editor does not draw Blawby's product image or its proportions, so a save sends them back as they were;
// Blawby's own pages draw both, and their form fills them itself.
test('a Hero save keeps the product image and proportions a business editor does not draw', async () => {
  const { blockMediaSlots, requestBlock } = await import('../../server/utils/block-fields.ts')
  const hero = { id: 'hero-1', type: 'hero', data: { title: 'Welcome', image_ratio: 'portrait', image_position: 'top' },
    media: [{ asset_id: 'asset-1', slot: 'media', sort_order: 0 }, { asset_id: 'asset-2', slot: 'featured', sort_order: 0 }] }
  const sent = (platform: boolean) => requestBlock(hero, slot => blockMediaSlots('en', 'hero', platform).has(slot))
  assert.deepEqual(sent(false), { ...hero, media: [{ asset_id: 'asset-2', slot: 'featured', sort_order: 0 }] })
  assert.deepEqual(sent(true), { ...hero, media: [] })
  const story = { id: 'story-1', type: 'media_text', data: { title: 'Our story', image_ratio: 'square', image_position: 'center' }, media: [] }
  assert.deepEqual(requestBlock(story, slot => blockMediaSlots('en', 'media_text', false).has(slot)), story)
})
