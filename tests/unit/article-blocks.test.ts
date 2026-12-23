import assert from 'node:assert/strict'
import { test } from 'node:test'
import { articleBlocksRequest, blockProblem, mergeUp, type ArticleBlock } from '../../shared/article-blocks.ts'

const text = (markdown: string, id = 'text'): ArticleBlock => ({ id, type: 'markdown', data: { markdown, editor_mode: 'rich' } })
const heading = (words: string): ArticleBlock => ({ id: 'heading', type: 'heading', level: 2, data: { text: words } })
const words = (blocks: ArticleBlock[] | undefined) => blocks?.map(block => block.data.text ?? block.data.markdown)

test('a text block runs on into the one above it, and what cannot share a line keeps its own', () => {
  assert.deepEqual(words(mergeUp([text('One', 'a'), text('**two** three', 'b')], 1)), ['One**two** three'])
  assert.deepEqual(words(mergeUp([text('One', 'a'), text('- two\n- three', 'b')], 1)), ['One\n\n- two\n- three'])
  assert.deepEqual(words(mergeUp([text('```\ncode\n```', 'a'), text('after', 'b')], 1)), ['```\ncode\n```\n\nafter'])
  assert.deepEqual(words(mergeUp([text('Costs ', 'a'), heading('5 * 4')], 1)), ['Costs 5 \\* 4'])
  assert.deepEqual(words(mergeUp([heading('Title '), text('**bold** & [link](https://example.com)\n\nThe rest')], 1)), ['Title bold & link', 'The rest'])
  assert.equal(mergeUp([heading('Title'), text('- a list')], 1), undefined)
  assert.equal(mergeUp([{ id: 'photo', type: 'image', data: {}, media: [] }, text('Below')], 1), undefined)
})

test('a call to action with nothing in it is left out of the article, and one with a button needs its link', () => {
  const cta = (data: Record<string, unknown>): ArticleBlock => ({ id: 'cta', type: 'cta', data: { title: '', description: null, label: null, url: null, ...data } })
  assert.deepEqual(articleBlocksRequest([text('Kept'), cta({})]).map(block => block.type), ['markdown'])
  assert.equal(blockProblem(cta({ label: 'Book' })), 'missing_link')
  assert.equal(blockProblem(cta({ label: 'Book', url: '/booking' })), undefined)
})
