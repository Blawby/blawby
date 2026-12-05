import React from 'react'
import { Page } from '../../../src/native/Page'
import { useWorkspace } from '../../../src/native/session'

export default function Today() {
  const { sections } = useWorkspace()
  return <Page key={sections.today!.document.endpoint} screen="today" documentPath={sections.today!.document.endpoint} />
}
