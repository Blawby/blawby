import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isInternalRoute, isSiteLink, siteHref } from './site-link.ts'

test('site links keep rooted paths and exclude external or ambiguous destinations', () => {
  for (const path of ['/', '/stays', '/about?source=home#team']) assert.equal(isInternalRoute(path), true)
  for (const path of ['https://example.com', '//example.com', '/\\example.com', '/ about', 'javascript:alert(1)']) assert.equal(isInternalRoute(path), false)
})

test('saving accepts web URLs, contact links, site paths and fragments', () => {
  for (const link of ['/contact', 'https://example.com', 'https://example.com/a b', 'mailto:host@example.com', 'tel:+15555550100', 'http://example.com', 'sms:+15555550100', '#contact', '/about?q=yes#contact']) assert.equal(isSiteLink(link), true)
  for (const link of ['javascript:alert(1)', 'data:text/html,x', '//example.com', '/\\example.com', 'relative/path', '?query=yes', 'whatsapp:hello', 'ftp://example.com']) { assert.equal(isSiteLink(link), false) }
})

test('block writes validate link records, list records and playable videos', async () => {
  const { validateContentBlockData } = await import('../utils/tenant-page-block-validation.ts')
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

test('rendering preserves safe stored shapes and refuses encoded executable schemes', async () => {
  const { renderMarkdownToHtml } = await import('../utils/markdown.ts')
  const { loadDomPurify } = await import('../utils/dom-purify-loader.ts')
  const sanitizer = await loadDomPurify()
  for (const href of ['/contact', 'https://example.com', 'mailto:host@example.com', 'tel:+15555550100', 'http://example.com', '#anchor', 'sms:+15555550100', 'relative/path', '?q=yes', 'whatsapp:hello', '//example.com']) {
    assert.equal(siteHref(href), href)
    const rendered = renderMarkdownToHtml(`[Open](${href})`)
    assert.ok(rendered.includes(`href="${href}"`))
    assert.ok(sanitizer.sanitize(rendered).includes(`href="${href}"`))
  }
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', 'file:///secret', 'java\tscript:alert(1)', '&#106;avascript&colon;alert(1)', 'java&Tab;script:alert(1)']) {
    assert.equal(siteHref(href), '')
    assert.ok(!renderMarkdownToHtml(`<a href="${href}">Open</a>`).includes(`href="${href}"`))
    assert.ok(!sanitizer.sanitize(`<a href="${href}">Open</a>`).includes(`href="${href}"`))
  }
})
