import type { DashboardProps } from './host'
export declare function createDashboardRoot(element: HTMLElement, initial?: DashboardProps): {
  render(props: DashboardProps): void
  unmount(): void
}
