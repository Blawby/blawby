import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isInternalRoute, isSiteLink, siteHref } from './site-link.ts'

test('site links keep rooted paths and exclude external or ambiguous destinations', () => {
  for (const path of ['/', '/stays', '/about?source=home#team']) assert.equal(isInternalRoute(path), true)
  for (const path of ['https://example.com', '//example.com', '/\\example.com', '/ about', 'javascript:alert(1)']) assert.equal(isInternalRoute(path), false)
})

test('only site paths, HTTPS, email and telephone links execute', () => {
  for (const link of ['/contact', 'https://example.com', 'https://example.com/a b', 'mailto:host@example.com', 'tel:+15555550100']) assert.equal(isSiteLink(link), true)
  for (const link of ['javascript:alert(1)', 'data:text/html,x', '//example.com', '/\\example.com', 'http://example.com', 'ftp://example.com']) { assert.equal(isSiteLink(link), false); assert.equal(siteHref(link), '') }
})

test('block writes validate link records, list records and playable videos', async () => {
  const { validateContentBlockData } = await import('../utils/tenant-page-blocks.ts')
  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//example.com', '/\\example.com']) {
    assert.throws(() => validateContentBlockData('hero', { cta_url: url }), /Enter a valid link/)
    assert.throws(() => validateContentBlockData('button_group', { buttons: [{ label: 'Go', url }] }), /Enter a valid link/)
    assert.throws(() => validateContentBlockData('social_posts', { call_to_action: { label: 'Go', url } }), /Enter a valid link/)
  }
  assert.throws(() => validateContentBlockData('video', { url: '/x' }), /Enter a YouTube video link/)
  for (const markdown of ['[Open](javascript:alert(1))', '<a href="ftp://example.com">Open</a>']) {
    assert.throws(() => validateContentBlockData('markdown', { markdown, editor_mode: 'source' }), /Enter a valid link/)
  }

})
