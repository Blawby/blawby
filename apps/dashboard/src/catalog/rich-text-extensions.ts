import { mergeAttributes, type JSONContent, type MarkdownToken } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import Code from '@tiptap/extension-code'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import { OrderedList } from '@tiptap/extension-list'
import Mention from '@tiptap/extension-mention'
import Placeholder from '@tiptap/extension-placeholder'
import { markdownText } from '../../../../shared/markdown-editor-mode'

/** Text is stored as it was typed (see markdownText). Code, by TipTap's own check, and the text of a bare link are written unchanged. */
const TypedMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event)
    const manager = this.editor.markdown as unknown as { encodeTextForMarkdown(text: string, node: JSONContent, parent: unknown): string }
    const encode = manager.encodeTextForMarkdown.bind(manager)
    manager.encodeTextForMarkdown = (text, node, parent) => markdownText(text, encode('&', node, parent) === '&' || Boolean(node.marks?.some(mark => mark.type === 'link' && mark.attrs?.bare)))
  },
})

/** An image keeps the quote its title was written with. */
function imageAttributes(token: MarkdownToken) {
  return { src: token.href, alt: token.text, title: token.title, quote: /'\)$/.test(token.raw ?? '') ? "'" : '"' }
}

/** An image written inside a link, `[![alt](src)](href)`, is one image that keeps its link. */
const StoredImage = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), href: { default: null, rendered: false }, quote: { default: '"', rendered: false } }
  },
  parseMarkdown: (token, helpers) => helpers.createNode('image', imageAttributes(token)),
  renderMarkdown: node => {
    const { src = '', alt = '', title, quote = '"', href } = node.attrs ?? {}
    const image = `![${alt}](${src}${title ? ` ${quote}${title}${quote}` : ''})`
    return href ? `[${image}](${href})` : image
  },
})

/** An address written bare, as an email or a URL, stays bare; a link around a single image becomes that image. */
const StoredLink = Link.extend({
  addAttributes() {
    return { ...this.parent?.(), bare: { default: false, rendered: false } }
  },
  parseMarkdown: (token, helpers) => {
    const tokens = token.tokens ?? []
    if (tokens.length === 1 && tokens[0].type === 'image') return helpers.createNode('image', { ...imageAttributes(tokens[0]), href: token.href })
    return helpers.applyMark('link', helpers.parseInline(tokens), { href: token.href, title: token.title || null, bare: token.raw === token.text })
  },
  renderMarkdown: (node, h) => {
    const text = h.renderChildren(node)
    const { href = '', title, bare } = node.attrs ?? {}
    if (bare) return text
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`
  },
})

/** A numbered list is what Markdown numbers, `1.` or `1)`. TipTap also reads letters and roman numerals as markers, so "No. Under the law" would become a list, which the
 * published page shows as the sentence it is. */
const tokenizer = OrderedList.config.markdownTokenizer!
const NumberedList = OrderedList.extend({
  markdownTokenizer: { ...tokenizer, tokenize: (src, tokens, lexer) => /^ {0,3}\d+[.)]\s/.test(src) ? tokenizer.tokenize(src, tokens, lexer) : undefined },
})

/** The editor's schema and its Markdown: what it can show is what it stores. */
export function richTextExtensions({ accent, placeholder }: { accent: string; placeholder: string }) {
  return [
    TypedMarkdown.configure({ markedOptions: { gfm: true } }),
    StarterKit.configure({ heading: { levels: [2, 3] }, trailingNode: false, code: false, horizontalRule: false, link: false, orderedList: false, dropcursor: { color: accent, width: 2 } }),
    StoredLink.configure({ openOnClick: false }),
    NumberedList,
    Code.extend({ excludes: 'code' }),
    HorizontalRule.extend({ renderHTML() { return ['div', mergeAttributes(this.options.HTMLAttributes, { 'data-type': this.name }), ['hr']] } }),
    StoredImage,
    Mention.configure({ HTMLAttributes: { class: 'mention' },
      renderText: ({ node }) => `${node.attrs.mentionSuggestionChar ?? '@'}${node.attrs.label ?? node.attrs.id}`,
      renderHTML: ({ options, node }) => ['span', mergeAttributes({ 'data-type': 'mention' }, options.HTMLAttributes), `${node.attrs.mentionSuggestionChar ?? '@'}${node.attrs.label ?? node.attrs.id}`] }),
    Placeholder.configure({ placeholder, showOnlyWhenEditable: false, showOnlyCurrent: true }),
  ]
}
