import type { ComponentProps } from 'react'
import { CaretInView } from '../KeyboardSpace'
import Editor from './RichText.dom'

// The page is as tall as its text, so a drag on it scrolls the screen: on Android Expo's web view keeps every drag to itself unless told not to.
export default function RichText(props: ComponentProps<typeof Editor>) {
  return <CaretInView>{onCaret => <Editor {...props} onCaret={onCaret} dom={{ matchContents: true, scrollEnabled: false, nestedScrollEnabled: false, hideKeyboardAccessoryView: true }} />}</CaretInView>
}
