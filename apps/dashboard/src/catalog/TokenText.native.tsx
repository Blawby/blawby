import { use, type ComponentProps } from 'react'
import { CaretInView } from '../KeyboardSpace'
import { editorFontCss } from './editor-fonts'
import Editor from './TokenText.dom'

export default function TokenText(props: ComponentProps<typeof Editor>) {
  const fontCss = use(editorFontCss())
  return <CaretInView>{onCaret => <Editor {...props} fontCss={fontCss} onCaret={onCaret} />}</CaretInView>
}
