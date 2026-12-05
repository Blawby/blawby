import type { DashboardProps } from './host'
export declare function createDashboardRoot(element: HTMLElement, initial?: DashboardProps, hydrated?: () => void): {
  render(props: DashboardProps): void
  unmount(): void
}
