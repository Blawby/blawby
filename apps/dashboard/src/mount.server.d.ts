import type { DashboardProps } from './host'
export declare function renderScreen(screen: Exclude<DashboardProps['screen'], 'all_homes' | 'places' | 'insights' | 'form' | 'preview'>, document: unknown, origin: string, documentPath: string, route: string): { html: string; sheet: { id: string; textContent: string } }
