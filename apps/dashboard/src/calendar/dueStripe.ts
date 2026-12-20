/** Stripes across an unpaid stretch: 6pt bands every 12pt at 45 degrees, at 30% while not yet due, 85% once owed. */
export const DUE_STRIPE = { band: 6, gap: 6, upcoming: 0.3, owed: 0.85 }
export type DueStripesProps = { id: string; left: number; width: number; height: number; color: string; owed: boolean }
