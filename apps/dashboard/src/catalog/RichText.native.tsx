import { use, type ComponentProps } from 'react'
import { editorFontCss } from './editor-fonts'
import Editor from './RichText.dom'

export default function RichText(props: ComponentProps<typeof Editor>) {
  return <Editor {...props} fontCss={use(editorFontCss())} />
}
