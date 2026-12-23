import { markdownRequiresSourceMode } from './markdown-editor-mode'
import { youTubeVideoId } from './youtube-video'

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

/** What a writer can add to an article, in the order its menu offers them. */
export const ARTICLE_INSERTS = ['image', 'video', 'faq', 'how_to', 'cta', 'subscribe', 'divider', 'transcript'] as const
export type ArticleInsert = typeof ARTICLE_INSERTS[number]

const STARTS: Record<ArticleInsert, () => Record<string, unknown>> = {
  image: () => ({ caption: '' }),
  video: () => ({ url: '', title: '', caption: '' }),
  faq: () => ({ source: 'page_qa' }),
  how_to: () => ({ steps: [{ name: '', text: '' }] }),
  cta: () => ({ title: '', description: null, label: null, url: null }),
  subscribe: () => ({}),
  divider: () => ({}),
  transcript: () => ({ label: null, markdown: '' }),
}

let made = 0
const create = (type: string, data: Record<string, unknown>): ArticleBlock => ({ key: `new-${++made}`, type, data, ...type === 'image' ? { media: [] } : {} })
/** A text block's words, edited as Markdown source once they hold a table or HTML the rich editor cannot keep. */
export const markdownData = (markdown: string, mode: unknown = 'rich') => ({ markdown, editor_mode: mode === 'source' || markdownRequiresSourceMode(markdown) ? 'source' : 'rich' })
const text = (markdown = '') => create('markdown', markdownData(markdown))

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

/** An image waiting for its picture, a video for its link and a transcript for its text stay on the canvas and out of the saved article. */
function isSavable(block: ArticleBlock) {
  if (block.type === 'image') return Boolean(block.media?.length)
  if (block.type === 'video') return written(block.data.url)
  if (block.type === 'transcript') return written(block.data.markdown)
  return true
}
export const hasPendingBlocks = (blocks: ArticleBlock[]) => blocks.some(block => !isSavable(block))

/** The article's blocks as a request carries them: a picture is its asset and its slot. */
export function articleBlocksRequest(blocks: ArticleBlock[]) {
  return blocks.filter(isSavable).map(({ key: _key, media, ...block }) => ({ ...block,
    ...media ? { media: media.map(({ asset_id, slot, sort_order }) => ({ asset_id, slot, ...sort_order === undefined ? {} : { sort_order } })) } : {} }))
}

/** A video that was started needs its YouTube link and its title before the article can be saved. */
export const hasIncompleteVideo = (blocks: ArticleBlock[]) => blocks.some(block => block.type === 'video'
  && Object.values(block.data).some(written) && (!youTubeVideoId(block.data.url) || !written(block.data.title)))

/** An article with nothing in it but empty text has no body to publish. */
export const hasArticleBody = (blocks: ArticleBlock[]) => blocks.some(block => isSavable(block) && !isEmptyText(block))

/** Puts a new block at an empty text block, or after one with text in it. */
export function insertBlock(blocks: ArticleBlock[], index: number, type: ArticleInsert): ArticleBlock[] {
  const block = create(type, STARTS[type]())
  return withTrailingText(isEmptyText(blocks[index]) ? splice(blocks, index, 1, block) : splice(blocks, index + 1, 0, block))
}
export const addCoverBlock = (blocks: ArticleBlock[]): ArticleBlock[] => [create('image', STARTS.image()), ...blocks]
export const addTextAfter = (blocks: ArticleBlock[], index: number): ArticleBlock[] => splice(blocks, index + 1, 0, text())

/** Puts a block at the cursor of a text block: the text before it stays, and the text after it follows the new block. */
export function splitBlock(blocks: ArticleBlock[], index: number, type: ArticleInsert, before: string, after: string): ArticleBlock[] {
  const block = blocks[index]!
  return withTrailingText(splice(blocks, index, 1, { ...block, data: { ...block.data, ...markdownData(before, block.data.editor_mode) } }, create(type, STARTS[type]()), ...after ? [text(after)] : []))
}

export function moveBlock(blocks: ArticleBlock[], index: number, direction: -1 | 1): ArticleBlock[] {
  const target = index + direction
  if (target < 0 || target >= blocks.length) return blocks
  return withTrailingText(splice(splice(blocks, index, 1), target, 0, blocks[index]!))
}

export const removeBlock = (blocks: ArticleBlock[], index: number): ArticleBlock[] => withTrailingText(splice(blocks, index, 1))

/**
 * The saved article on the canvas it was saved from. Each saved block takes the id and content the server stored and keeps its place on screen, and
 * a block still waiting for its picture, link or text stays where it is.
 */
export function reconcileBlocks(canvas: ArticleBlock[], saved: ArticleBlock[]): ArticleBlock[] {
  // The empty block the canvas ends on is the writer's place, not the saved article's: it stays the same one.
  const place = canvas.at(-1)
  if (place && !place.id && isEmptyText(place) && !isTextBlock(saved.at(-1))) return [...canvas.length > 1 ? reconcileBlocks(canvas.slice(0, -1), saved).slice(0, -1) : saved, place]
  const sent = canvas.filter(isSavable)
  if (sent.length !== saved.length || sent.some((block, index) => block.type !== saved[index]!.type || block.id && block.id !== saved[index]!.id)) return withTrailingText(saved)
  let at = 0
  return withTrailingText(canvas.map(block => isSavable(block) ? { ...saved[at++]!, key: block.key ?? block.id } : block))
}

const PLACEHOLDER = /\{\{\s*component\b[^}]*\}\}/gi
const plainText = (markdown: string) => markdown
  .replace(PLACEHOLDER, ' ').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/^#{1,6}\s+/gm, '').replace(/[*_~>`-]/g, ' ').replace(/\s+/g, ' ').trim()

/** What an article with no excerpt of its own is introduced by: its first written text, cut at a word. */
export function generatedExcerpt(blocks: ArticleBlock[], limit = 180) {
  const prose = blocks.filter(isTextBlock).map(block => plainText(blockText(block))).find(Boolean) ?? ''
  return prose.length <= limit ? prose : `${prose.slice(0, limit - 1).replace(/\s+\S*$/, '')}…`
}
