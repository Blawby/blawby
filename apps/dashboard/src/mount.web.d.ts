import type { ShellProps } from './host'
export type { ShellProps, ShellWorkspace } from './host'
export declare function createDashboardRoot(element: HTMLElement, initial?: ShellProps, hydrated?: () => void): {
  render(props: ShellProps): void
  unmount(): void
}
