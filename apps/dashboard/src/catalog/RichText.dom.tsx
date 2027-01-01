'use dom'
import { errorChainForTelemetry, type ErrorTelemetryEntry } from '../../../../shared/error-telemetry'
import { dashboardFontFamily } from '../../../../shared/dashboard-presentation'
import React, { useEffect, useId, useRef, useState } from 'react'
import type { DOMProps } from 'expo/dom'
import { followCaret, type Caret } from './caret'
import { editorFontCss } from './editor-fonts'
import { Editor, Extension } from '@tiptap/core'
import { Suggestion } from '@tiptap/suggestion'
import { isTextShape, type ArticleInsert } from '../../../../shared/article-blocks'
import { richTextExtensions } from './rich-text-extensions'
import type { LucideIcon } from 'lucide-react'
import Bold from 'lucide-react/dist/esm/icons/bold.js'
import Captions from 'lucide-react/dist/esm/icons/captions.js'
import Heading from 'lucide-react/dist/esm/icons/heading.js'
import Heading2 from 'lucide-react/dist/esm/icons/heading-2.js'
import Heading3 from 'lucide-react/dist/esm/icons/heading-3.js'
import Images from 'lucide-react/dist/esm/icons/images.js'
import Info from 'lucide-react/dist/esm/icons/info.js'
import MousePointerClick from 'lucide-react/dist/esm/icons/mouse-pointer-click.js'
import Pilcrow from 'lucide-react/dist/esm/icons/pilcrow.js'
import Video from 'lucide-react/dist/esm/icons/video.js'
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

/** Where the keyboard moves the whole block, or, at one end of its text, runs it on into the block beside it. */
export type BlockKey = 'up' | 'down' | 'back' | 'forward'
type SlashItem = { label: string; icon: LucideIcon; run(): void }
/** The "/" menu while it is open: what matches what was typed after the slash, and where it hangs. */
type Slash = { items: SlashItem[]; at: number; left: number; top: number; choose(item: SlashItem): void }

/** What a writer can put at the cursor: the text after the cursor moves below it. */
const BLOCK_ICONS: Record<ArticleInsert, LucideIcon> = { image: ImageIcon, heading: Heading, how_to: ListOrdered, callout: Info, gallery: Images, video: Video, quote: Quote, bulleted_list: List, numbered_list: ListOrdered,
  faq: MessagesSquare, cta: MousePointerClick, subscribe: MailPlus, transcript: Captions, divider: Minus, paragraph: Pilcrow }

/** What the toolbar outside the editor has it do to the text at the cursor. */
export type TextCommand = 'bold' | 'italic' | 'link' | 'paragraph' | 'heading_2' | 'heading_3' | 'quote' | 'bulleted_list' | 'numbered_list'
export interface TextMarks { bold: boolean; italic: boolean; link: boolean }
const MENU_WIDTH = 216, MENU_HEIGHT = 276

// These tags have the same representation in the editor's Markdown. Keep embeds,
// tables and attributes that Markdown cannot represent in the source field.
const TEXT_TAG = /^<\/?(?:p|strong|b|em|i|s|del|code|h[23]|blockquote|ul|ol|li|br|hr|a)\s*\/?>$/i
const LINK_TAG = /^<a(?:\s+(?:href|title)=(?:"[^"]*"|'[^']*'))+\s*>$/i

function canEditFormatted(editor: Editor, value: string, formatHtml: boolean | undefined): boolean {
  if (editor.getMarkdown() === value) return true
  if (!formatHtml) return false
  const parser = editor.markdown!.instance
  let hasHtml = false
  let unsupported = false
  parser.walkTokens(parser.lexer(value), token => {
    if (token.type === 'table') unsupported = true
    if (token.type !== 'html') return
    hasHtml = true
    if (token.raw.match(/<[^>]*>/g)?.some(tag => !TEXT_TAG.test(tag) && !LINK_TAG.test(tag))) unsupported = true
  })
  return hasHtml && !unsupported
}

/**
 * Markdown written as formatted text. TipTap with the extensions in rich-text-extensions, stored as the same Markdown, so a value opened and saved untouched is the value
 * it was. An Expo DOM component: the page on web and a
 * web view on iOS and Android run this one editor.
 */
export default function RichText({ label, canvas, formatHtml, run, onMarks, onBlockKey, invalid, required, describedBy, value, placeholder, editable, labels, ink, inserts, sectionBoundaries, onChange, onFocusChange, onSplit, onSource, onFailure, onCaret }: {
  label: string
  /** Drawn as the text it is, with no frame or toolbar: "/" on an empty line lists `inserts`, and the formatting is run from outside. */
  canvas?: boolean
  /** Display stored HTML using the editor schema. Only a user edit writes the serialized Markdown. */
  formatHtml?: boolean
  /** The last command from outside, run once for each `n`; `caret` puts the cursor `at` a place in the text, counted from its end where it is negative. */
  run?: { n: number; command: TextCommand | 'caret' | 'blur'; at?: number }
  /** The formatting at the cursor, as it changes. */
  onMarks?(marks: TextMarks): Promise<void>
  /** `at` is where the cursor will be once the text has run on into the block beside it; it is absent where this block is empty. */
  onBlockKey?(key: BlockKey, at?: number): Promise<void>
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
  inserts: Array<{ value: ArticleInsert; label: string }>
  sectionBoundaries?: boolean
  onChange(markdown: string): Promise<void>
  onFocusChange?(active: boolean): Promise<void>
  /** Opens the section form with a draft split at the end of the selected top-level block. */
  onSplit(block: ArticleInsert, before: string, after: string): Promise<void>
  /** The stored Markdown holds what this editor cannot keep: it is edited as its source instead. */
  onSource(): Promise<void>
  /** The editor could not start: the field says so and cannot be saved. */
  onFailure(cause: ErrorTelemetryEntry[]): Promise<void>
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
  const [slash, setSlash] = useState<Slash | null>(null)
  const slashItems = useRef<SlashItem[]>([])
  const menuId = useId(), option = slash ? `${menuId}-${slash.at}` : undefined
  const latest = useRef({ onChange, onFocusChange, onSplit, onBlockKey, slash })
  latest.current = { onChange, onFocusChange, onSplit, onBlockKey, slash }

  const attributes = () => ({ role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'aria-invalid': String(invalid), 'aria-required': String(required), 'aria-readonly': String(!editable),
    ...describedBy ? { 'aria-describedby': describedBy } : {}, ...option ? { 'aria-controls': menuId, 'aria-activedescendant': option } : {} })
  const editorProps = () => ({ attributes: attributes(), handleKeyDown: (view: Editor['view'], event: KeyboardEvent) => {
    const send = latest.current.onBlockKey
    if (!send) return false
    const { doc, selection } = view.state
    const key = (event.metaKey || event.ctrlKey) && event.shiftKey ? event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : undefined
      : !event.metaKey && !event.ctrlKey && !event.altKey && !doc.textContent && doc.childCount === 1 && doc.firstChild?.isTextblock ? event.key === 'Backspace' ? 'back' : event.key === 'Delete' ? 'forward' : undefined : undefined
    if (key) { void send(key); return true }
    if (!selection.empty || selection.$from.depth !== 1 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
    if (event.key === 'Backspace' && selection.from === 1 && doc.firstChild?.type.name === 'paragraph') { void send('back', 1 - doc.content.size); return true }
    if (event.key === 'Delete' && selection.from === doc.content.size - 1) { void send('forward', selection.from); return true }
    return false
  } })
  /** The "/" menu, drawn by this component where the suggestion says the cursor is. */
  const slashMenu = () => Extension.create({ name: 'slashMenu', addProseMirrorPlugins() {
    const place = (props: { items: SlashItem[]; command(item: SlashItem): void; clientRect?: (() => DOMRect | null) | null }) => {
      const cursor = props.clientRect?.(), frame = element.current?.getBoundingClientRect()
      setSlash(cursor && frame && props.items.length ? { items: props.items, at: 0, choose: props.command, top: cursor.bottom - frame.top + 4, left: Math.max(0, Math.min(cursor.left - frame.left, frame.width - MENU_WIDTH)) } : null)
    }
    return [Suggestion<SlashItem, SlashItem>({ editor: this.editor, char: '/', startOfLine: true,
      // Only a line that holds nothing else offers it, so a "/" typed before words stays a "/".
      allow: ({ state }) => { const { $from } = state.selection; return $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parentOffset === $from.parent.content.size },
      items: ({ query }) => slashItems.current.filter(item => item.label.toLocaleLowerCase().startsWith(query.toLocaleLowerCase())),
      command: ({ editor: current, range, props }) => { current.chain().focus().deleteRange(range).run(); props.run() },
      render: () => ({ onStart: place, onUpdate: place, onExit: () => setSlash(null), onKeyDown: ({ event }) => {
        const open = latest.current.slash
        if (!open) return false
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
        if (step) { setSlash({ ...open, at: (open.at + step + open.items.length) % open.items.length }); return true }
        if (event.key !== 'Enter' && event.key !== 'Tab') return false
        open.choose(open.items[open.at]!)
        return true
      } }) })]
  } })
  useEffect(() => {
    let created: Editor
    try { created = new Editor({
      element: element.current!,
      content: value,
      contentType: 'markdown',
      editable,
      editorProps: editorProps(),
      extensions: [...richTextExtensions({ accent: ink.accent, placeholder }), ...canvas ? [slashMenu()] : []],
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
    if (!canEditFormatted(created, value, formatHtml)) { created.destroy(); void onSource(); return }
    setEditor(created)
    const unfollow = onCaret && followCaret(created, caret => { void onCaret(caret) })
    return () => { unfollow?.(); created.destroy() }
  }, [])

  useEffect(() => {
    if (!editor) return
    const echoed = reported.current.lastIndexOf(value)
    if (echoed >= 0) { reported.current = reported.current.slice(echoed); return }
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    if (!canEditFormatted(editor, value, formatHtml)) { void onSource(); return }
    reported.current = [value]
  }, [editor, value, formatHtml])
  useEffect(() => { editor?.setEditable(editable) }, [editor, editable])
  useEffect(() => { editor?.setOptions({ editorProps: editorProps() }) }, [editor, label, invalid, required, editable, describedBy, option])
  // The cursor stays in the writing while the arrows move down the menu.
  useEffect(() => { if (option) document.getElementById(option)?.scrollIntoView({ block: 'nearest' }) }, [option])

  const marked = JSON.stringify({ bold: Boolean(editor?.isActive('bold')), italic: Boolean(editor?.isActive('italic')), link: Boolean(editor?.isActive('link')) })
  useEffect(() => { void onMarks?.(JSON.parse(marked) as TextMarks) }, [marked])
  const ran = useRef(0)
  useEffect(() => {
    if (!editor || !run || run.n === ran.current) return
    ran.current = run.n
    if (run.command === 'caret') editor.commands.focus(run.at! < 0 ? editor.state.doc.content.size + run.at! : run.at!)
    else if (run.command === 'blur') editor.commands.blur()
    else if (run.command === 'link') setLinking(current => current === null ? String(editor.getAttributes('link').href ?? '') : null)
    else shape(run.command)
  }, [editor, run?.n])

  async function split(block: ArticleInsert) {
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
  function shape(command: Exclude<TextCommand, 'link'>) {
    if (command === 'bold') chain().toggleBold().run()
    else if (command === 'italic') chain().toggleItalic().run()
    else if (command === 'heading_2' || command === 'heading_3') chain().toggleHeading({ level: command === 'heading_2' ? 2 : 3 }).run()
    else if (command === 'quote') chain().toggleBlockquote().run()
    else if (command === 'bulleted_list') chain().toggleBulletList().run()
    else if (command === 'numbered_list') chain().toggleOrderedList().run()
    else chain().clearNodes().run()
  }

  if (editor && canvas) slashItems.current = inserts.map(({ value: insert, label }) => ({ label, icon: BLOCK_ICONS[insert], run: () => { if (isTextShape(insert)) shape(insert); else void split(insert) } }))
  const linkForm = linking !== null ? <form onSubmit={event => { event.preventDefault(); applyLink() }} style={{ display: 'flex', gap: 8, padding: 8, ...canvas ? {} : { borderBottom: `1px solid ${ink.border}` } }}>
    <input autoFocus type="url" inputMode="url" aria-label={labels.link_url} placeholder="https://" value={linking} onChange={event => setLinking(event.target.value)}
      style={{ flex: 1, minWidth: 0, height: 32, padding: '0 8px', border: `1px solid ${ink.border}`, borderRadius: 6, background: ink.card, color: ink.text, font: 'inherit', fontSize: 16 }} />
    <button type="submit" style={{ height: 32, padding: '0 12px', border: 0, borderRadius: 6, background: ink.text, color: ink.card, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.apply}</button>
    {on('link') ? <button type="button" onClick={() => { editor!.chain().focus().extendMarkRange('link').unsetLink().run(); setLinking(null) }}
      style={{ height: 32, padding: '0 12px', border: `1px solid ${ink.border}`, borderRadius: 6, background: 'transparent', color: ink.text, font: 'inherit', fontSize: 14, cursor: 'pointer' }}>{labels.remove_link}</button> : null}
  </form> : null
  const floating = { background: ink.card, color: ink.text, border: `1px solid ${ink.border}`, borderRadius: 8, fontFamily: dashboardFontFamily, zIndex: 3 }

  // The web view of the apps is as tall as its content: it grows by the menu while one is open, so the menu is not cut off.
  const overhang = 'ReactNativeWebView' in window && (slash || canvas && linkForm) ? MENU_HEIGHT : undefined
  const cursor = canvas && linkForm && editor && element.current ? { at: editor.view.coordsAtPos(editor.state.selection.from), frame: element.current.getBoundingClientRect() } : undefined

  // Expo's page is a flex row, which would draw the editor only as wide as its words and leave the rest of the line dead to a tap.
  return <div style={{ width: '100%', boxSizing: 'border-box', paddingBottom: overhang, position: 'relative', border: canvas && !invalid ? undefined : `1px solid ${invalid ? ink.accent : ink.border}`, borderRadius: 8, background: canvas ? undefined : ink.card, color: ink.text, fontFamily: dashboardFontFamily }}>
    <style>{`${editorFontCss}
      .rich-text .ProseMirror { outline: none; min-height: ${canvas ? '28px' : '128px'}; padding: ${canvas ? 0 : '12px 16px'}; font-size: 16px; line-height: 1.75; word-wrap: break-word; }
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
    {editable && !canvas ? <div role="toolbar" aria-label={labels.insert} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, padding: 4, borderBottom: `1px solid ${ink.border}` }}>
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
    {editable && !canvas ? linkForm : null}
    <div ref={element} className="rich-text" />
    {cursor ? <div style={{ ...floating, position: 'absolute', left: 0, right: 0, maxWidth: 420, top: cursor.at.bottom - cursor.frame.top + 6 }}>{linkForm}</div> : null}
    {slash ? <div id={menuId} role="listbox" aria-label={labels.insert} style={{ ...floating, position: 'absolute', left: slash.left, top: slash.top, width: MENU_WIDTH, maxHeight: MENU_HEIGHT, overflowY: 'auto', padding: 6, boxShadow: '0 6px 16px rgb(0 0 0 / 0.1)', boxSizing: 'border-box' }}>
      {slash.items.map((item, at) => <button key={item.label} id={`${menuId}-${at}`} type="button" role="option" aria-selected={at === slash.at} onMouseDown={event => event.preventDefault()} onClick={() => slash.choose(item)}
        style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', height: 44, padding: '0 12px', border: 0, borderRadius: 6, cursor: 'pointer', textAlign: 'left', background: at === slash.at ? ink.text : 'transparent', color: at === slash.at ? ink.card : ink.text, font: 'inherit', fontSize: 15 }}>
        <item.icon size={20} strokeWidth={2} aria-hidden />{item.label}</button>)}
    </div> : null}
  </div>
}
