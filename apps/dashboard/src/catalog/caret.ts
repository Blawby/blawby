import type { Editor } from '@tiptap/core'

/** Where the caret stands on the editor's page. */
export interface Caret { top: number; bottom: number }

/**
 * Tells the app where the caret is, so its scroll keeps it in view (`CaretInView`). The page is as tall as what it holds: when iOS moves it for the
 * keyboard, that cuts it off inside its own frame, so it goes back.
 */
export function followCaret(editor: Editor, tell: (caret: Caret | null) => void) {
  editor.on('focus', where)
  editor.on('selectionUpdate', where)
  editor.on('blur', () => tell(null))
  function where() {
    if (!editor.isFocused) return
    const { top, bottom } = editor.view.coordsAtPos(editor.state.selection.head)
    tell({ top: top + window.scrollY, bottom: bottom + window.scrollY })
  }
  const stay = () => { if (window.scrollY) window.scrollTo(0, 0) }
  window.addEventListener('scroll', stay)
  return () => window.removeEventListener('scroll', stay)
}
