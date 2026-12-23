'use dom'
import { errorChainForTelemetry, type ErrorTelemetryEntry } from '../../../../shared/error-telemetry'
import { dashboardFontFamily } from '../../../../shared/dashboard-presentation'
import React, { useEffect, useRef, useState } from 'react'
import type { DOMProps } from 'expo/dom'
import { followCaret, type Caret } from './caret'
import { Editor } from '@tiptap/core'
import type { SplitBlockType } from '../../../../shared/catalog-screen'
import { richTextExtensions } from './rich-text-extensions'
import type { LucideIcon } from 'lucide-react'
import Bold from 'lucide-react/dist/esm/icons/bold.js'
import Heading2 from 'lucide-react/dist/esm/icons/heading-2.js'
import Heading3 from 'lucide-react/dist/esm/icons/heading-3.js'
import ImageIcon from 'lucide-react/dist/esm/icons/image.js'
import Italic from 'lucide-react/dist/esm/icons/italic.js'
import Link from 'lucide-react/dist/esm/icons/link.js'
import List from 'lucide-react/dist/esm/icons/list.js'
import ListOrdered from 'lucide-react/dist/esm/icons/list-ordered.js'
import MailPlus from 'lucide-react/dist/esm/icons/mail-plus.js'
import MessagesSquare from 'lucide-react/dist/esm/icons/messages-square.js'
import Minus from 'lucide-react/dist/esm/icons/minus.js'
import Quote from 'lucide-react/dist/esm/icons/quote.js'

export interface RichTextLabels {
  bold: string; italic: string; link: string; link_url: string; remove_link: string; apply: string
  heading_2: string; heading_3: string; quote: string; bulleted_list: string; numbered_list: string; divider: string; insert: string; unavailable: string; split_failed: string
}
export interface RichTextInk { text: string; secondary: string; border: string; accent: string; muted: string; card: string }

/** The block a writer can put at the cursor: the text after the cursor moves below it. */
const BLOCK_ICONS: Record<SplitBlockType, LucideIcon> = { image: ImageIcon, faq: MessagesSquare, how_to: ListOrdered, subscribe: MailPlus }

/**
 * Markdown written as formatted text. TipTap with the extensions in rich-text-extensions, stored as the same Markdown, so a value opened and saved untouched is the value
 * it was. An Expo DOM component: the page on web and a
 * web view on iOS and Android run this one editor.
 */
export default function RichText({ label, canvas, invalid, required, describedBy, value, placeholder, editable, labels, ink, inserts, sectionBoundaries, onChange, onFocusChange, onSplit, onSource, onFailure, fontCss, onCaret }: {
  label: string
  canvas?: boolean
  required: boolean
  /** The id of the words said under the field: its error. */
  describedBy?: string
  /** The field cannot be saved as it is: its error is said under it. */
  invalid: boolean
  value: string
  placeholder: string
  editable: boolean
  labels: RichTextLabels
  ink: RichTextInk
  inserts: Array<{ value: SplitBlockType; label: string }>
  sectionBoundaries?: boolean
  onChange(markdown: string): Promise<void>
  onFocusChange?(active: boolean): Promise<void>
  /** Opens the section form with a draft split at the end of the selected top-level block. */
  onSplit(block: SplitBlockType, before: string, after: string): Promise<void>
  /** The stored Markdown holds what this editor cannot keep (a table, raw HTML, a heading below 3): it is edited as its source instead. */
  onSource(): Promise<void>
  /** The editor could not start: the field says so and cannot be saved. */
  onFailure(cause: ErrorTelemetryEntry[]): Promise<void>
  fontCss?: string
  /** The apps': their scroll follows the caret. The browser scrolls to it itself. */
  onCaret?(caret: Caret | null): Promise<void>
  dom?: DOMProps
}) {
  const element = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  // The Markdown this editor reported that has not yet come back as the value. A value it reported is its own echo, however late it arrives, and is not set again over
  // the writer's cursor; only a value it never reported is a change from outside.
  const reported = useRef<string[]>([value])
  const [, redraw] = useState(0)
  const [linking, setLinking] = useState<string | null>(null)
  const placedCursor = useRef(false)
  const latest = useRef({ onChange, onFocusChange, onSplit })
  latest.current = { onChange, onFocusChange, onSplit }

  const attributes = () => ({ role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'aria-invalid': String(invalid), 'aria-required': String(required), 'aria-readonly': String(!editable),
    ...describedBy ? { 'aria-describedby': describedBy } : {} })
  useEffect(() => {
    let created: Editor
    try { created = new Editor({
      element: element.current!,
      content: value,
      contentType: 'markdown',
      editable,
      editorProps: { attributes: attributes() },
      extensions: richTextExtensions({ accent: ink.accent, placeholder }),
      onUpdate: ({ editor: current, transaction, appendedTransactions }) => {
        if (!transaction.docChanged && !appendedTransactions.some(appended => appended.docChanged)) return
        const markdown = current.getMarkdown()
        reported.current.push(markdown)
        void latest.current.onChange(markdown)
      },
      onFocus: () => { placedCursor.current = true; void latest.current.onFocusChange?.(true) },
      onBlur: () => { void latest.current.onFocusChange?.(false) },
      onSelectionUpdate: () => redraw(count => count + 1),
      onTransaction: () => redraw(count => count + 1),
    }) } catch (cause) {
      void onFailure(errorChainForTelemetry(cause, 'expo'))
      return
    }
    if (created.getMarkdown() !== value) { created.destroy(); void onSource(); return }
    setEditor(created)
    const unfollow = onCaret && followCaret(created, caret => { void onCaret(caret) })
    return () => { unfollow?.(); created.destroy() }
  }, [])

  useEffect(() => {
    if (!editor) return
    const echoed = reported.current.lastIndexOf(value)
    if (echoed >= 0) { reported.current = reported.current.slice(echoed); return }
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    if (editor.getMarkdown() !== value) { void onSource(); return }
    reported.current = [value]
  }, [editor, value])
  useEffect(() => { editor?.setEditable(editable) }, [editor, editable])
  useEffect(() => { editor?.setOptions({ editorProps: { attributes: attributes() } }) }, [editor, label, invalid, required, editable, describedBy])

  async function split(block: SplitBlockType) {
    if (!editor) return
    const { doc, selection } = editor.state
    const cursor = sectionBoundaries
      ? editor.view.hasFocus() && selection.$from.depth ? selection.$from.after(1) : doc.content.size
      : placedCursor.current ? selection.from : doc.content.size
    const before = editor.markdown!.serialize(doc.cut(0, cursor).toJSON()).trim()
    const after = editor.markdown!.serialize(doc.cut(cursor, doc.content.size).toJSON()).trim()
    await latest.current.onSplit(block, before, after)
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

  return <div style={{ border: canvas && !invalid ? undefined : `1px solid ${invalid ? ink.accent : ink.border}`, borderRadius: 8, background: canvas ? undefined : ink.card, color: ink.text, fontFamily: dashboardFontFamily }}>
    <style>{`${fontCss ?? ''}
      .rich-text .ProseMirror { outline: none; min-height: 128px; padding: ${canvas ? '12px 0' : '12px 16px'}; font-size: 16px; line-height: 1.75; word-wrap: break-word; }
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
      {inserts.map(insert => button(insert.label, BLOCK_ICONS[insert.value], false, () => void split(insert.value), insert.label))}
    </div> : null}
    {editable && linking !== null ? <form onSubmit={event => { event.preventDefault(); applyLink() }} style={{ display: 'flex', gap: 8, padding: 8, borderBottom: `1px solid ${ink.border}` }}>
      <input autoFocus type="url" inputMode="url" aria-label={labels.link_url} placeholder="https://" value={linking} onChange={event => setLinking(event.target.value)}
        style={{ flex: 1, minWidth: 0, height: 32, padding: '0 8px', border: `1px solid ${ink.border}`, borderRadius: 6, background: ink.card, color: ink.text, font: 'inherit', fontSize: 16 }} />
      <button type="submit" style={{ height: 32, padding: '0 12px', border: 0, borderRadius: 6, background: ink.text, color: ink.card, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.apply}</button>
      {on('link') ? <button type="button" onClick={() => { editor!.chain().focus().extendMarkRange('link').unsetLink().run(); setLinking(null) }}
        style={{ height: 32, padding: '0 12px', border: `1px solid ${ink.border}`, borderRadius: 6, background: 'transparent', color: ink.text, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.remove_link}</button> : null}
    </form> : null}
    <div ref={element} className="rich-text" />
  </div>
}
