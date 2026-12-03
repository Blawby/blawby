import type { DashboardProps } from './host'
export declare function createDashboardRoot(element: HTMLElement): {
  render(props: DashboardProps): void
  unmount(): void
}
