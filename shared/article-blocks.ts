import { markdownRequiresSourceMode, markdownText } from './markdown-editor-mode'
import { isSiteLink } from './site-link'
import { videoDuration, youTubeVideoId } from './youtube-video'

/** One block of an article on its writing canvas. `key` is the canvas's own name for a block that has no id yet; it is never sent. */
export interface ArticleBlock {
  key?: string
  id?: string
  parent_block_id?: string | null
  type: string
  level?: number | null
  data: Record<string, unknown>
  media?: Array<{ asset_id: string; slot: string; sort_order?: number; public_url?: string | null; thumbnail_url?: string | null; kind?: string | null }>
}

/** A text block's own shapes: its Markdown holds them, so choosing one shapes the line rather than adding a block of another type. */
export const TEXT_SHAPES = ['paragraph', 'quote', 'bulleted_list', 'numbered_list'] as const
export type TextShape = typeof TEXT_SHAPES[number]
/** What a writer can add to an article, in the order "/" offers them. */
export const ARTICLE_INSERTS = ['image', 'heading', 'how_to', 'callout', 'gallery', 'video', 'quote', 'bulleted_list', 'numbered_list', 'faq', 'cta', 'subscribe', 'transcript', 'divider', 'paragraph'] as const
export type ArticleInsert = typeof ARTICLE_INSERTS[number]
export const isTextShape = (type: ArticleInsert): type is TextShape => (TEXT_SHAPES as readonly string[]).includes(type)

const STARTS: Record<Exclude<ArticleInsert, TextShape>, () => Record<string, unknown>> = {
  image: () => ({ caption: '' }),
  heading: () => ({ text: '' }),
  callout: () => ({ title: null, body: null }),
  gallery: () => ({ caption: null }),
  video: () => ({ url: '', title: '', caption: '' }),
  faq: () => ({ source: 'page_qa' }),
  how_to: () => ({ steps: [{ name: '', text: '' }] }),
  cta: () => ({ title: '', description: null, label: null, url: null }),
  subscribe: () => ({}),
  divider: () => ({}),
  transcript: () => ({ label: null, markdown: '' }),
}

let made = 0
const create = (type: string, data: Record<string, unknown>): ArticleBlock => ({ key: `new-${++made}`, type, ...type === 'heading' ? { level: 2 } : {}, data, ...type === 'image' || type === 'gallery' ? { media: [] } : {} })
/** A text block's words, edited as Markdown source once they hold a table or HTML the rich editor cannot keep. */
export const markdownData = (markdown: string, mode: unknown = 'rich') => ({ markdown, editor_mode: mode === 'source' || markdownRequiresSourceMode(markdown) ? 'source' : 'rich' })
const text = (markdown = '') => create('markdown', markdownData(markdown))
const start = (type: ArticleInsert) => isTextShape(type) ? text() : create(type, STARTS[type]())

/** A block the writer types into. */
export const isTextBlock = (block: ArticleBlock | undefined) => block?.type === 'markdown' || block?.type === 'heading'
export const blockText = (block: ArticleBlock) => String(block.data[block.type === 'heading' ? 'text' : 'markdown'] ?? '')
export const isEmptyText = (block: ArticleBlock | undefined) => Boolean(block && isTextBlock(block) && !blockText(block).trim())
const splice = (blocks: ArticleBlock[], at: number, removed: number, ...added: ArticleBlock[]) => [...blocks.slice(0, at), ...added, ...blocks.slice(at + removed)]
const written = (value: unknown) => String(value ?? '').trim() !== ''

/** Every article ends on a block to write in, so there is always somewhere to go on writing. */
export function withTrailingText(blocks: ArticleBlock[]): ArticleBlock[] {
  return isTextBlock(blocks.at(-1)) ? blocks : [...blocks, text()]
}

export const parseArticleBlocks = (value: string) => JSON.parse(value) as ArticleBlock[]

/** What keeps a block from being saved, named as the canvas's words for it. */
export type ArticleBlockProblem = 'missing_image' | 'missing_callout' | 'missing_transcript' | 'missing_heading' | 'missing_step' | 'incomplete_video' | 'invalid_duration' | 'invalid_link' | 'missing_link' | 'refused_section'
export function blockProblem({ type, data, media }: ArticleBlock): ArticleBlockProblem | undefined {
  if ((type === 'image' || type === 'gallery') && !media?.length) return 'missing_image'
  if (type === 'callout' && ![data.title, data.body].some(written) && ![data.items, data.buttons].some(list => Array.isArray(list) && list.length)) return 'missing_callout'
  if (type === 'transcript' && !written(data.markdown)) return 'missing_transcript'
  if (type === 'heading' && !written(data.text)) return 'missing_heading'
  if (type === 'how_to' && !(Array.isArray(data.steps) && data.steps.length && data.steps.every(step => written(step?.name)))) return 'missing_step'
  if (type === 'video' && (!youTubeVideoId(data.url) || !written(data.title))) return 'incomplete_video'
  if (type === 'video' && written(data.duration) && !videoDuration(data.duration)) return 'invalid_duration'
  if (type === 'cta' && written(data.url) && !isSiteLink(String(data.url))) return 'invalid_link'
  if (type === 'cta' && written(data.label) && !written(data.url)) return 'missing_link'
}

/** An empty line the canvas offers to write in: the writer's place, not the article's. */
const isPlace = (block: ArticleBlock) => !block.id && isEmptyText(block)
/** A call to action nothing was written in: saving the article removes it. */
const isBlankCta = ({ type, data, media }: ArticleBlock) => type === 'cta' && !media?.length && !Object.values(data).some(written)
/** The blocks of the canvas that are the article's, in the order a request carries them. */
export const articleOf = (canvas: ArticleBlock[]) => canvas.filter(block => !isPlace(block) && !isBlankCta(block))

/** The article's blocks as a request carries them: a picture is its asset and its slot. */
export function articleBlocksRequest(canvas: ArticleBlock[]) {
  return articleOf(canvas).map(({ key: _key, media, ...block }) => ({ ...block,
    ...media ? { media: media.map(({ asset_id, slot, sort_order }) => ({ asset_id, slot, ...sort_order === undefined ? {} : { sort_order } })) } : {} }))
}

/** An article with nothing in it but empty text has no body to publish. */
export const hasArticleBody = (blocks: ArticleBlock[]) => blocks.some(block => !blockProblem(block) && !isEmptyText(block))

/** Puts a new block at an empty text block, or after one with text in it. */
export function insertBlock(blocks: ArticleBlock[], index: number, type: ArticleInsert): ArticleBlock[] {
  const block = start(type)
  return withTrailingText(isEmptyText(blocks[index]) ? splice(blocks, index, 1, block) : splice(blocks, index + 1, 0, block))
}
export const addCoverBlock = (blocks: ArticleBlock[]): ArticleBlock[] => [create('image', STARTS.image()), ...blocks]
export const addTextAfter = (blocks: ArticleBlock[], index: number): ArticleBlock[] => splice(blocks, index + 1, 0, text())

/** Puts a block at the cursor of a text block: the text before it stays, and the text after it follows the new block. On an empty line the block takes its place. */
export function splitBlock(blocks: ArticleBlock[], index: number, type: ArticleInsert, before: string, after: string): ArticleBlock[] {
  const block = blocks[index]!
  return withTrailingText(splice(blocks, index, 1, ...before.trim() ? [{ ...block, data: { ...block.data, ...markdownData(before, block.data.editor_mode) } }] : [], start(type), ...after ? [text(after)] : []))
}

/** The same block again below itself, as a new one. */
export function duplicateBlock(blocks: ArticleBlock[], index: number): ArticleBlock[] {
  const { id: _id, key: _key, ...block } = blocks[index]!
  return splice(blocks, index + 1, 0, { ...structuredClone(block), key: `new-${++made}` })
}

export function moveBlock(blocks: ArticleBlock[], index: number, direction: -1 | 1): ArticleBlock[] {
  const target = index + direction
  if (target < 0 || target >= blocks.length) return blocks
  return withTrailingText(splice(splice(blocks, index, 1), target, 0, blocks[index]!))
}

/** Markdown that begins with a list, a quote, a heading, a code block, a table or a picture, not with a line of text. */
const SHAPED = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|[>|]|```|~~~|!\[|(?:[-*_][^\S\n]*){3,}(?:\n|$))/
/** Markdown whose last line closes a code block or is a rule, so nothing can follow it on that line. */
const CLOSED = /(?:^|\n)\s*(?:```|~~~|-{3,}|\*{3,}|_{3,})\s*$/
/** A line of Markdown as the words it shows. */
const lineText = (line: string) => line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\\([\\`*_[\]~])|[*_~`]/g, (_mark, kept: string | undefined) => kept ?? '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** The text block at `index` run on into the one above it, which keeps its place and its kind. Undefined where the two cannot be one: beside a picture, or a list under a heading. */
export function mergeUp(blocks: ArticleBlock[], index: number): ArticleBlock[] | undefined {
  const above = blocks[index - 1], block = blocks[index]
  if (!above || !block || !isTextBlock(above) || !isTextBlock(block)) return undefined
  if (above.type === 'heading') {
    const [line = '', ...rest] = block.type === 'heading' ? [blockText(block)] : blockText(block).split(/\n[^\S\n]*\n/)
    if (block.type === 'markdown' && SHAPED.test(line)) return undefined
    return withTrailingText(splice(blocks, index - 1, 2, { ...above, data: { ...above.data, text: blockText(above) + (block.type === 'heading' ? line : lineText(line).replace(/\s*\n\s*/g, ' ')) } },
      ...rest.length ? [{ ...block, data: { ...block.data, ...markdownData(rest.join('\n\n').trim(), block.data.editor_mode) } }] : []))
  }
  const before = blockText(above).replace(/\n+$/, '')
  const after = block.type === 'heading' ? markdownText(blockText(block), false) : blockText(block)
  const apart = block.type === 'markdown' && SHAPED.test(after) || CLOSED.test(before)
  return splice(blocks, index - 1, 2, { ...above, data: { ...above.data, ...markdownData(before + (apart ? '\n\n' : '') + after, above.data.editor_mode === 'source' ? 'source' : block.data.editor_mode) } })
}

export const removeBlock = (blocks: ArticleBlock[], index: number): ArticleBlock[] => withTrailingText(splice(blocks, index, 1))

/** The saved article on the canvas it was saved from: each block takes the id and content the server stored and keeps its place on screen, and so does an empty line. */
export function reconcileBlocks(canvas: ArticleBlock[], saved: ArticleBlock[]): ArticleBlock[] {
  const sent = articleOf(canvas)
  if (sent.length !== saved.length || sent.some((block, index) => block.type !== saved[index]!.type || block.id && block.id !== saved[index]!.id)) return withTrailingText(saved)
  let at = 0
  return withTrailingText(canvas.flatMap(block => isBlankCta(block) ? [] : isPlace(block) ? block : { ...saved[at++]!, key: block.key ?? block.id }))
}

const PLACEHOLDER = /\{\{\s*component\b[^}]*\}\}/gi
const plainText = (markdown: string) => markdown
  .replace(PLACEHOLDER, ' ').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/^#{1,6}\s+/gm, '').replace(/[*_~>`-]/g, ' ').replace(/\s+/g, ' ').trim()

/** How a text begins, without its Markdown, cut at a word. */
export function textOpening(markdown: string, limit: number) {
  const prose = plainText(markdown)
  return prose.length <= limit ? prose : `${prose.slice(0, limit - 1).replace(/\s+\S*$/, '')}…`
}

/** What an article with no excerpt of its own is introduced by: its first written text. */
export const generatedExcerpt = (blocks: ArticleBlock[]) => blocks.filter(isTextBlock).map(block => textOpening(blockText(block), 180)).find(Boolean) ?? ''
