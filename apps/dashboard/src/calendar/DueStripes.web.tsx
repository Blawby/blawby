import React from 'react'
import { DUE_STRIPE, type DueStripesProps } from './dueStripe'

/** The browser draws the same bands as a CSS gradient. */
export function DueStripes({ left, width, color, owed }: DueStripesProps) {
  const { band, gap } = DUE_STRIPE
  return <div aria-hidden style={{ position: 'absolute', top: 0, bottom: 0, left, width, pointerEvents: 'none', opacity: owed ? DUE_STRIPE.owed : DUE_STRIPE.upcoming,
    backgroundImage: `repeating-linear-gradient(-45deg, ${color} 0 ${band}px, transparent ${band}px ${band + gap}px)` }} />
}
