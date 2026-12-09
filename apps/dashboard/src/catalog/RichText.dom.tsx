'use dom'
import React, { useEffect, useRef, useState } from 'react'
import type { DOMProps } from 'expo/dom'
import { Editor, mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import Code from '@tiptap/extension-code'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Image from '@tiptap/extension-image'
import Mention from '@tiptap/extension-mention'
import Placeholder from '@tiptap/extension-placeholder'
import { Bold, Heading2, Heading3, Image as ImageIcon, Italic, Link, List, ListOrdered, MailPlus, MessagesSquare, Minus, Quote, type LucideIcon } from 'lucide-react'

export interface RichTextLabels {
  bold: string; italic: string; link: string; link_url: string; remove_link: string; apply: string
  heading_2: string; heading_3: string; quote: string; bulleted_list: string; numbered_list: string; divider: string; insert: string
}
export interface RichTextInk { text: string; secondary: string; border: string; accent: string; muted: string; card: string }

/** The block a writer can put at the cursor: the text after the cursor moves below it. */
const BLOCK_ICONS: Record<string, LucideIcon> = { 'i-lucide-image': ImageIcon, 'i-lucide-messages-square': MessagesSquare, 'i-lucide-list-ordered': ListOrdered, 'i-lucide-mail-plus': MailPlus }

/**
 * Markdown written as formatted text. TipTap with the extensions Nuxt UI's editor gave the Vue dashboard (StarterKit with headings 2 and 3, inline code that excludes other
 * marks, images, mentions, a placeholder), stored as the same Markdown, so a value opened and saved untouched is the value it was. An Expo DOM component: the page on web and a
 * web view on iOS and Android run this one editor.
 */
export default function RichText({ label, invalid, value, placeholder, editable, labels, ink, inserts, onChange, onSplit }: {
  label: string
  /** The field cannot be saved as it is: its error is said under it. */
  invalid: boolean
  value: string
  placeholder: string
  editable: boolean
  labels: RichTextLabels
  ink: RichTextInk
  inserts: Array<{ value: string; label: string; icon: string }>
  onChange(markdown: string): Promise<void>
  onSplit(block: string, before: string, after: string): Promise<void>
  dom?: DOMProps
}) {
  const element = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  // The last Markdown this editor reported, so the value coming back as a prop is not set again over the writer's cursor.
  const reported = useRef(value)
  const [, redraw] = useState(0)
  const [linking, setLinking] = useState<string | null>(null)
  const latest = useRef({ onChange, onSplit })
  latest.current = { onChange, onSplit }

  useEffect(() => {
    const created = new Editor({
      element: element.current!,
      content: value,
      contentType: 'markdown',
      editable,
      editorProps: { attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label } },
      extensions: [
        Markdown.configure({ markedOptions: { gfm: true } }),
        StarterKit.configure({ heading: { levels: [2, 3] }, trailingNode: false, code: false, horizontalRule: false, dropcursor: { color: ink.accent, width: 2 }, link: { openOnClick: false } }),
        Code.extend({ excludes: 'code' }),
        HorizontalRule.extend({ renderHTML() { return ['div', mergeAttributes(this.options.HTMLAttributes, { 'data-type': this.name }), ['hr']] } }),
        Image.configure({}),
        Mention.configure({ HTMLAttributes: { class: 'mention' },
          renderText: ({ node }) => `${node.attrs.mentionSuggestionChar ?? '@'}${node.attrs.label ?? node.attrs.id}`,
          renderHTML: ({ options, node }) => ['span', mergeAttributes({ 'data-type': 'mention' }, options.HTMLAttributes), `${node.attrs.mentionSuggestionChar ?? '@'}${node.attrs.label ?? node.attrs.id}`] }),
        Placeholder.configure({ placeholder, showOnlyWhenEditable: false, showOnlyCurrent: true }),
      ],
      onUpdate: ({ editor: current, transaction, appendedTransactions }) => {
        if (!transaction.docChanged && !appendedTransactions.some(appended => appended.docChanged)) return
        reported.current = current.getMarkdown()
        void latest.current.onChange(reported.current)
      },
      onSelectionUpdate: () => redraw(count => count + 1),
      onTransaction: () => redraw(count => count + 1),
    })
    setEditor(created)
    return () => created.destroy()
  }, [])

  useEffect(() => {
    if (!editor || value === reported.current) return
    reported.current = value
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
  }, [editor, value])
  useEffect(() => { editor?.setEditable(editable) }, [editor, editable])
  useEffect(() => { editor?.setOptions({ editorProps: { attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'aria-invalid': String(invalid) } } }) }, [editor, label, invalid])

  function split(block: string) {
    if (!editor) return
    const { state } = editor
    const before = editor.markdown!.serialize(state.doc.cut(0, state.selection.from).toJSON())
    const after = editor.markdown!.serialize(state.doc.cut(state.selection.from, state.doc.content.size).toJSON()).trim()
    reported.current = before
    editor.chain().setMeta('addToHistory', false).setContent(before, { contentType: 'markdown', emitUpdate: false }).run()
    void latest.current.onSplit(block, before, after)
  }
  function applyLink() {
    if (!editor || linking === null) return
    const href = linking.trim()
    if (href) editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    else editor.chain().focus().extendMarkRange('link').unsetLink().run()
    setLinking(null)
  }

  const button = (label: string, Icon: LucideIcon, active: boolean, run: () => void, text?: string) =>
    <button key={label} type="button" aria-label={label} title={label} aria-pressed={active} disabled={!editable || !editor} onMouseDown={event => event.preventDefault()} onClick={run}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 32, minWidth: 32, justifyContent: 'center', padding: text ? '0 10px' : 0, border: 0, borderRadius: 6, cursor: 'pointer',
        background: active ? ink.muted : 'transparent', color: ink.text, font: 'inherit', fontSize: 14 }}>
      <Icon size={16} strokeWidth={2} aria-hidden />{text}
    </button>
  const on = (name: string, attributes?: Record<string, unknown>) => Boolean(editor?.isActive(name, attributes))
  const chain = () => editor!.chain().focus()

  return <div style={{ border: `1px solid ${invalid ? ink.accent : ink.border}`, borderRadius: 8, background: ink.card, color: ink.text, fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}>
    <style>{`
      .rich-text .ProseMirror { outline: none; min-height: 128px; padding: 12px 16px; font-size: 16px; line-height: 1.75; word-wrap: break-word; }
      .rich-text .ProseMirror > * + * { margin-top: 0.75em; }
      .rich-text .ProseMirror p { margin: 0; }
      .rich-text .ProseMirror h2 { font-size: 1.5em; line-height: 1.3; margin: 1em 0 0; font-weight: 700; }
      .rich-text .ProseMirror h3 { font-size: 1.25em; line-height: 1.35; margin: 1em 0 0; font-weight: 600; }
      .rich-text .ProseMirror > :first-child { margin-top: 0; }
      .rich-text .ProseMirror ul, .rich-text .ProseMirror ol { padding-left: 1.5em; margin: 0; }
      .rich-text .ProseMirror blockquote { margin: 0; padding-left: 1em; border-left: 3px solid ${ink.border}; color: ${ink.secondary}; }
      .rich-text .ProseMirror a { color: ${ink.accent}; text-decoration: underline; }
      .rich-text .ProseMirror code { background: ${ink.muted}; border-radius: 4px; padding: 0.1em 0.3em; font-size: 0.9em; }
      .rich-text .ProseMirror pre { background: ${ink.muted}; border-radius: 6px; padding: 12px; overflow-x: auto; }
      .rich-text .ProseMirror img { max-width: 100%; height: auto; border-radius: 6px; }
      .rich-text .ProseMirror hr { border: 0; border-top: 1px solid ${ink.border}; margin: 1em 0; }
      .rich-text .ProseMirror .is-empty::before { content: attr(data-placeholder); color: ${ink.secondary}; float: left; height: 0; pointer-events: none; }
    `}</style>
    {editable ? <div role="toolbar" aria-label={labels.insert} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, padding: 4, borderBottom: `1px solid ${ink.border}` }}>
      {button(labels.bold, Bold, on('bold'), () => chain().toggleBold().run())}
      {button(labels.italic, Italic, on('italic'), () => chain().toggleItalic().run())}
      {button(labels.link, Link, on('link') || linking !== null, () => setLinking(linking === null ? String(editor?.getAttributes('link').href ?? '') : null))}
      {button(labels.heading_2, Heading2, on('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
      {button(labels.heading_3, Heading3, on('heading', { level: 3 }), () => chain().toggleHeading({ level: 3 }).run())}
      {button(labels.quote, Quote, on('blockquote'), () => chain().toggleBlockquote().run())}
      {button(labels.bulleted_list, List, on('bulletList'), () => chain().toggleBulletList().run())}
      {button(labels.numbered_list, ListOrdered, on('orderedList'), () => chain().toggleOrderedList().run())}
      {button(labels.divider, Minus, false, () => chain().setHorizontalRule().run())}
      {inserts.length ? <span aria-hidden style={{ width: 1, height: 20, margin: '0 4px', background: ink.border }} /> : null}
      {inserts.map(insert => {
        const Icon = BLOCK_ICONS[insert.icon]
        if (!Icon) throw new Error(`No icon for ${insert.icon}`)
        return button(insert.label, Icon, false, () => split(insert.value), insert.label)
      })}
    </div> : null}
    {linking !== null ? <form onSubmit={event => { event.preventDefault(); applyLink() }} style={{ display: 'flex', gap: 8, padding: 8, borderBottom: `1px solid ${ink.border}` }}>
      <input autoFocus type="url" inputMode="url" aria-label={labels.link_url} placeholder="https://" value={linking} onChange={event => setLinking(event.target.value)}
        style={{ flex: 1, minWidth: 0, height: 32, padding: '0 8px', border: `1px solid ${ink.border}`, borderRadius: 6, background: ink.card, color: ink.text, font: 'inherit', fontSize: 16 }} />
      <button type="submit" style={{ height: 32, padding: '0 12px', border: 0, borderRadius: 6, background: ink.text, color: ink.card, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.apply}</button>
      {on('link') ? <button type="button" onClick={() => { editor!.chain().focus().extendMarkRange('link').unsetLink().run(); setLinking(null) }}
        style={{ height: 32, padding: '0 12px', border: `1px solid ${ink.border}`, borderRadius: 6, background: 'transparent', color: ink.text, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.remove_link}</button> : null}
    </form> : null}
    <div ref={element} className="rich-text" />
  </div>
}
