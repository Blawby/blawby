import { use, type ComponentProps } from 'react'
import { editorFontCss } from './editor-fonts'
import Editor from './TokenText.dom'

export default function TokenText(props: ComponentProps<typeof Editor>) {
  return <Editor {...props} fontCss={use(editorFontCss())} />
}
