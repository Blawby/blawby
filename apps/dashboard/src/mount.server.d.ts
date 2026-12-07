import type { ShellProps } from './host'
export declare function renderShell(props: Omit<ShellProps, 'host' | 'colorScheme'>, origin: string): { html: string; sheet: { id: string; textContent: string } }
