import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownHeadings, renderMarkdownToHtml } from '../../utils/markdown.ts'

test('the table of contents names each h2 and h3 by the id the rendered body gives it', () => {
  const markdown = [
    '# Title', '## Setup', 'Text', '### `get_product` & you’re done', '## Setup', '#### Deep', '> ## Quoted', '| a |\n|---|\n| b |', '## Café 1',
  ].join('\n\n')
  const rendered = [...renderMarkdownToHtml(markdown, 4).matchAll(/<h([23]) id="([^"]+)"/g)].map(([, depth, id]) => ({ id, depth: Number(depth) }))
  const headings = markdownHeadings(markdown, 4)
  assert.deepEqual(headings.map(({ id, depth }) => ({ id, depth })), rendered)
  assert.deepEqual(headings.map(heading => heading.text), ['Setup', 'get_product & you’re done', 'Setup', 'Quoted', 'Café 1'])
})

test('localized Markdown links keep heading anchors and images without changing later renders', () => {
  const markdown = '## Help\n\n[About **us**](/about?view=details#team) [External](https://example.com) [Section](#help)\n\n![Photo](/photo.jpg)'
  const rendered = renderMarkdownToHtml(markdown, 4, href => href.startsWith('/') ? `/th${href}` : href)
  assert.match(rendered, /<h2 id="help-4">Help<\/h2>/)
  assert.match(rendered, /href="\/th\/about\?view=details#team">About <strong>us<\/strong><\/a>/)
  assert.match(rendered, /href="https:\/\/example.com"/)
  assert.match(rendered, /href="#help"/)
  assert.match(rendered, /src="\/photo.jpg"/)
  const source = renderMarkdownToHtml(markdown, 4)
  assert.match(source, /href="\/about\?view=details#team"/)
  assert.doesNotMatch(source, /\/th\//)
})

test('raw HTML hrefs cannot bypass the site link policy', () => {
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', 'file:///secret', 'java&#x09;script:alert(1)']) {
    const html = renderMarkdownToHtml(`<a href="${href}">Open</a>`)
    assert.match(html, /href="#"/)
    assert.equal(html.includes(`href="${href}"`), false)
  }
  for (const href of ['/contact', 'https://example.com', 'mailto:host@example.com', 'tel:+15555550100', '#section', '//example.com', 'ftp://example.com', 'custom:open', 'relative/path', 'http://example.com', 'sms:+15555550100']) {
    assert.match(renderMarkdownToHtml(`<a href="${href}">Open</a>`), new RegExp(`href="${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`))
  }
})
