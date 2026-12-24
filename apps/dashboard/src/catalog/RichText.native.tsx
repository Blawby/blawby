import type { ComponentProps } from 'react'
import { CaretInView } from '../KeyboardSpace'
import Editor from './RichText.dom'

export default function RichText(props: ComponentProps<typeof Editor>) {
  return <CaretInView>{onCaret => <Editor {...props} onCaret={onCaret} dom={{ matchContents: true, scrollEnabled: false, hideKeyboardAccessoryView: true }} />}</CaretInView>
}
