import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownText } from '../../shared/markdown-editor-mode.ts'

test('markdownText stores typed text as typed and escapes only what Markdown would read as something else', () => {
  assert.equal(markdownText('Fish & chips <3', false), 'Fish & chips <3')
  assert.equal(markdownText('a &amp; b', false), 'a &amp;amp; b')
  assert.equal(markdownText('AT&T;', false), 'AT&amp;T;')
  assert.equal(markdownText('<div>', false), '&lt;div>')
  assert.equal(markdownText('> quote', false), '&gt; quote')
  assert.equal(markdownText('a > b', false), 'a > b')
  assert.equal(markdownText('*not bold* [x]', false), '\\*not bold\\* \\[x\\]')
  assert.equal(markdownText('a & <div> *x*', true), 'a & <div> *x*')
})
