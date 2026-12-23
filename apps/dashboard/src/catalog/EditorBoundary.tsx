import React from 'react'

/** A rich text field whose editor could not load: the field says so in its place. */
export class EditorBoundary extends React.Component<{ children: React.ReactNode; failed(cause: unknown): void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(cause: Error) { this.props.failed(cause) }
  render() { return this.state.failed ? null : this.props.children }
}
