import React from 'react'
import { Page } from '../../../src/native/Page'
import { useWorkspace } from '../../../src/native/session'

export default function Inbox() {
  const { sections } = useWorkspace()
  return <Page key={sections.messages!.document.endpoint} screen="layout" documentPath={sections.messages!.document.endpoint} />
}
