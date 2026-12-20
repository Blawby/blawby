import React from 'react'
import Svg, { Defs, Pattern, Rect } from 'react-native-svg'
import { DUE_STRIPE, type DueStripesProps } from './dueStripe'

/** An unpaid stretch of a reservation bar: diagonal bands, the bar's words while not yet due, red once owed. */
export function DueStripes({ id, left, width, height, color, owed }: DueStripesProps) {
  const tile = DUE_STRIPE.band + DUE_STRIPE.gap
  return <Svg pointerEvents="none" style={{ position: 'absolute', top: 0, left, width }} width={width} height={height}>
    <Defs><Pattern id={id} patternUnits="userSpaceOnUse" width={tile} height={tile} patternTransform="rotate(45)">
      <Rect width={DUE_STRIPE.band} height={tile} fill={color} fillOpacity={owed ? DUE_STRIPE.owed : DUE_STRIPE.upcoming} /></Pattern></Defs>
    <Rect width="100%" height="100%" fill={`url(#${id})`} />
  </Svg>
}
