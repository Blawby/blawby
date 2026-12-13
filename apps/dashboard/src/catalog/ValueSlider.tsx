import React from 'react'
import { NumberStepper } from '../FormControls'

export type ValueSliderProps = React.ComponentProps<typeof NumberStepper> & {
  min: number; max: number; position: number; stepSize: number; editor: React.ReactNode; suffix?: string
}

export function ValueSlider({ position: _position, editor: _editor, suffix: _suffix, ...stepper }: ValueSliderProps) {
  return <NumberStepper {...stepper} />
}
