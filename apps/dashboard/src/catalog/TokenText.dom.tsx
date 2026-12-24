'use dom'
import { errorChainForTelemetry, type ErrorTelemetryEntry } from '../../../../shared/error-telemetry'
import { dashboardFontFamily } from '../../../../shared/dashboard-presentation'
import React, { useEffect, useRef, useState } from 'react'
import type { DOMProps } from 'expo/dom'
import { followCaret, type Caret } from './caret'
import { editorFontCss } from './editor-fonts'
import { Editor, Extension, InputRule, Node, mergeAttributes, type JSONContent } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Slice, type Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'

export interface TokenTextInk { text: string; secondary: string; border: string; accent: string; tint: string; card: string; disabled: string }
type Variable = { value: string; label: string }

/**
 * A variable in the text: one piece, shown by its label as a chip and stored as its token. The caret cannot enter it; Backspace before it and Delete after it
 * remove it whole.
 */
const VariableNode = Node.create({
  name: 'variable',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({ value: { default: '' }, label: { default: '' } }),
  // A chip copied inside the editor pastes back as the same variable, not as its label.
  parseHTML: () => [{ tag: 'span[data-variable]', getAttrs: element => ({ value: element.getAttribute('data-variable'), label: element.textContent }) }],
  renderHTML: ({ node }) => ['span', mergeAttributes({ 'data-variable': node.attrs.value, contenteditable: 'false', class: 'variable' }), node.attrs.label],
  renderText: ({ node }) => node.attrs.value,
  addKeyboardShortcuts() {
    const remove = (backward: boolean) => () => {
      const { selection } = this.editor.state
      if (!selection.empty) return false
      const near = backward ? selection.$from.nodeBefore : selection.$from.nodeAfter
      if (near?.type.name !== this.name) return false
      const at = backward ? selection.from - near.nodeSize : selection.from
      return this.editor.commands.deleteRange({ from: at, to: at + near.nodeSize })
    }
    return { Backspace: remove(true), Delete: remove(false) }
  },
})

/** The text as the editor's document: a paragraph a line, and each token the field offers a variable. Every other character, an unknown `{{…}}` included, is text. */
function documentOf(value: string, variables: readonly Variable[]): JSONContent {
  return { type: 'doc', content: value.split('\n').map(line => {
    const content: JSONContent[] = []
    let text = ''
    for (let at = 0; at < line.length;) {
      const variable = variables.find(item => line.startsWith(item.value, at))
      if (!variable) { text += line[at]; at++; continue }
      if (text) content.push({ type: 'text', text })
      text = ''
      content.push({ type: 'variable', attrs: { value: variable.value, label: variable.label } })
      at += variable.value.length
    }
    if (text) content.push({ type: 'text', text })
    return { type: 'paragraph', ...content.length ? { content } : {} }
  }) }
}

/** A run of the document as text: its lines joined, each variable its token. Text opened and left untouched is the text it was. */
function textOf(content: Fragment): string {
  const lines: string[] = []
  let line: string | null = null
  const inline = (child: ProseMirrorNode) => child.type.name === 'variable' ? String(child.attrs.value) : child.text ?? ''
  content.forEach(child => {
    if (child.isBlock) { if (line !== null) lines.push(line); line = null; let text = ''; child.forEach(part => { text += inline(part) }); lines.push(text) }
    else line = (line ?? '') + inline(child)
  })
  if (line !== null) lines.push(line)
  return lines.join('\n')
}

/**
 * Plain text with variables, as Airbnb's quick reply editor: the variables are chips inside the text, and `insert` puts the chosen ones at the caret.
 * TipTap with a paragraph a line and one inline node, no marks and no Markdown. An Expo DOM component: the page on web and a web view on iOS and Android run this one editor.
 */
export default function TokenText({ label, canvas, invalid, required, describedBy, value, echo, placeholder, editable, variables, maxLength, ink, insert, onChange, onFocusChange, onFailure, onCaret, onDrawn }: {
  label: string
  /** Part of a writing canvas: drawn without a frame, as RichText's. */
  canvas?: boolean
  required: boolean
  describedBy?: string
  invalid: boolean
  value: string
  /** The number of this editor's change that `value` answers, when it answers one. */
  echo?: number
  placeholder: string
  editable: boolean
  variables: Variable[]
  /** The stored text's limit: a variable whose token would pass it cannot be added. */
  maxLength?: number
  ink: TokenTextInk
  /** Variables to put at the caret, a space between them, or at the end of a text not yet touched, numbered so each choice is put once. */
  insert?: { variables: Variable[]; number: number }
  /** A change of the text, numbered so its answer can be told from a value set from elsewhere. */
  onChange(text: string, change: number): Promise<void>
  onFocusChange?(active: boolean): Promise<void>
  onFailure(cause: ErrorTelemetryEntry[]): Promise<void>
  /** The apps': their scroll follows the caret. The browser scrolls to it itself. */
  onCaret?(caret: Caret | null): Promise<void>
  /** The apps': the page shows the text, so what stood in for it goes. */
  onDrawn?(): Promise<void>
  dom?: DOMProps
}) {
  const element = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const latest = useRef({ onChange, onFocusChange, maxLength, variables, placeholder })
  latest.current = { onChange, onFocusChange, maxLength, variables, placeholder }
  // The changes this editor reported, by number, whose answer has not come back yet. A value that answers one of them is the editor's own text coming
  // back; any other (Cancel's reset, a refresh, a saved value the server changed) is set in the editor.
  const sent = useRef(new Map<number, string>())
  const count = useRef(0)
  const composing = useRef(false)
  const attributes = { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'aria-invalid': String(invalid), 'aria-required': String(required), 'aria-readonly': String(!editable), ...describedBy ? { 'aria-describedby': describedBy } : {} }
  const shownAttributes = useRef(attributes)
  const sliceOf = (schema: Editor['schema'], text: string) => new Slice(schema.nodeFromJSON(documentOf(text, latest.current.variables)).content, 1, 1)
  const editorProps = () => ({
    // Pasted text is read as this field reads its value: a paragraph a line, blank lines kept, and each token it offers a variable.
    clipboardTextParser: (text: string, _context: unknown, _plain: boolean, view: { state: { schema: Editor['schema'] } }) => sliceOf(view.state.schema, text.replace(/\r\n?/g, '\n')),
    clipboardTextSerializer: (slice: Slice) => textOf(slice.content),
    // A paste longer than the room left is cut to that room, never through a variable; the counter then reads the limit.
    transformPasted: (slice: Slice, view: { state: Editor['state'] }) => {
      const limit = latest.current.maxLength
      if (limit === undefined) return slice
      const { from, to } = view.state.selection
      const room = limit - textOf(view.state.doc.content).length + textOf(view.state.doc.slice(from, to).content).length
      const text = textOf(slice.content)
      if (text.length <= room) return slice
      let end = Math.max(0, room)
      for (const variable of latest.current.variables) {
        for (let at = text.indexOf(variable.value); at >= 0 && at < end; at = text.indexOf(variable.value, at + 1)) if (at + variable.value.length > end) end = at
      }
      return sliceOf(view.state.schema, text.slice(0, end))
    },
    // Letters being composed (an input method) are never refused partway; the limit applies to what is typed after.
    handleDOMEvents: { compositionstart: () => { composing.current = true; return false }, compositionend: () => { composing.current = false; return false } },
  })
  // The field's attributes, read at each update; a change between updates is written to the element directly, as setting the editor's options again would
  // write its selection back over a caret moved by keys it has not read yet.
  const Attributes = Extension.create({ name: 'fieldAttributes', addProseMirrorPlugins: () => [new Plugin({ props: { attributes: () => shownAttributes.current } })] })
  // The limit holds for every change, typed, pasted or inserted: one that would pass it is not made. A text already past it can still be shortened.
  const Limit = Extension.create({
    name: 'limit',
    addProseMirrorPlugins: () => [new Plugin({ filterTransaction: (transaction, state) => {
      const limit = latest.current.maxLength
      if (!transaction.docChanged || limit === undefined || transaction.getMeta('stored') || composing.current) return true
      const length = textOf(transaction.doc.content).length
      return length <= limit || length <= textOf(state.doc.content).length
    } })],
  })
  // A token the field offers, typed out whole, becomes its variable as its last brace is typed; the text stored is the same.
  const Typed = Extension.create({
    name: 'typedVariables',
    addInputRules() {
      const type = this.editor.schema.nodes.variable!
      return [new InputRule({ find: /\{\{[^{}]*\}\}$/, handler: ({ state, range, match }) => {
        const variable = latest.current.variables.find(item => item.value === match[0])
        if (!variable) return null
        state.tr.replaceWith(range.from, range.to, type.create({ value: variable.value, label: variable.label }))
      } })]
    },
  })

  useEffect(() => {
    let created: Editor
    try { created = new Editor({
      element: element.current!,
      content: documentOf(value, latest.current.variables),
      editable,
      editorProps: editorProps(),
      extensions: [
        StarterKit.configure({ blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false, dropcursor: false, gapcursor: false, hardBreak: false, heading: false,
          horizontalRule: false, italic: false, link: false, listItem: false, listKeymap: false, orderedList: false, strike: false, underline: false, trailingNode: false }),
        VariableNode,
        Attributes,
        Limit,
        Typed,
        Placeholder.configure({ placeholder: () => latest.current.placeholder, showOnlyWhenEditable: false }),
      ],
      // Only an edit of the text is reported: TipTap also updates when the editor turns editable, which is no change of the text.
      onUpdate: ({ editor: current, transaction, appendedTransactions }) => {
        if (!transaction.docChanged && !appendedTransactions.some(appended => appended.docChanged)) return
        const text = textOf(current.state.doc.content)
        count.current += 1
        sent.current.set(count.current, text)
        void latest.current.onChange(text, count.current)
      },
      onFocus: () => { void latest.current.onFocusChange?.(true) },
      onBlur: () => { sent.current.clear(); void latest.current.onFocusChange?.(false) },
    }) } catch (cause) {
      void onFailure(errorChainForTelemetry(cause, 'expo'))
      return
    }
    // A text this editor cannot give back unchanged is not opened in it.
    if (textOf(created.state.doc.content) !== value) { created.destroy(); void onFailure(errorChainForTelemetry(new Error('The message did not read back as it was stored'), 'expo')); return }
    created.commands.setTextSelection(created.state.doc.content.size)
    setEditor(created)
    const unfollow = onCaret && followCaret(created, caret => { void onCaret(caret) })
    return () => { unfollow?.(); created.destroy() }
  }, [])

  useEffect(() => {
    if (!editor) return
    const answered = echo !== undefined && sent.current.get(echo) === value
    for (const change of sent.current.keys()) if (echo !== undefined && change <= echo) sent.current.delete(change)
    if (answered || value === textOf(editor.state.doc.content)) return
    editor.chain().setMeta('stored', true).setContent(documentOf(value, variables), { emitUpdate: false }).run()
  }, [editor, value, echo])
  useEffect(() => { editor?.setEditable(editable, false) }, [editor, editable])
  // The second frame starts once the first, with the text in it, is on the screen.
  useEffect(() => { if (editor && onDrawn) requestAnimationFrame(() => requestAnimationFrame(() => { void onDrawn() })) }, [editor])
  useEffect(() => {
    shownAttributes.current = attributes
    if (!editor) return
    const dom = editor.view.dom
    for (const name of ['aria-label', 'aria-invalid', 'aria-required', 'aria-readonly', 'aria-describedby']) {
      const next = (attributes as Record<string, string | undefined>)[name]
      if (next === undefined) dom.removeAttribute(name)
      else dom.setAttribute(name, next)
    }
  }, [editor, label, invalid, required, editable, describedBy])

  const inserted = useRef(insert?.number)
  useEffect(() => {
    if (!editor || !insert || inserted.current === insert.number) return
    inserted.current = insert.number
    editor.commands.insertContent(insert.variables.flatMap((variable, index) => [...index ? [{ type: 'text', text: ' ' }] : [], { type: 'variable', attrs: variable }]))
  }, [editor, insert])

  return <div style={{ width: '100%', color: ink.text, fontFamily: dashboardFontFamily }}>
    <style>{`${editorFontCss}
      .token-text .ProseMirror { outline: none; min-height: 128px; padding: ${canvas ? '0' : '11px 12px'}; font-size: 16px; line-height: 1.5; white-space: pre-wrap; word-wrap: break-word; }
      .token-text .ProseMirror p { margin: 0; min-height: 1.5em; }
      .token-text .ProseMirror .variable { display: inline-block; padding: 0 8px; margin: 0 1px; border-radius: 999px; background: ${ink.tint}; color: ${ink.text}; font-weight: 500; line-height: 1.4; user-select: none; }
      .token-text .ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: ${ink.secondary}; float: left; height: 0; pointer-events: none; }
    `}</style>
    <div ref={element} className="token-text" style={{ border: canvas && !invalid ? undefined : `1px solid ${invalid ? ink.accent : ink.border}`, borderRadius: 8, background: canvas ? undefined : ink.card }} />
  </div>
}
