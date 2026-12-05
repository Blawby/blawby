import React from 'react'
import { Page } from '../../../src/native/Page'
import { useWorkspace } from '../../../src/native/session'

export default function Calendar() {
  const { sections } = useWorkspace()
  return <Page key={sections.calendar!.document.endpoint} screen="all_homes" documentPath={sections.calendar!.document.endpoint} />
}
