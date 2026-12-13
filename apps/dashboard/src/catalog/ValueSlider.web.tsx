import React from 'react'
import type { ValueSliderProps } from './ValueSlider'

export function ValueSlider({ label, value, min, max, step, disabled, onChange, ink }: ValueSliderProps) {
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
    disabled={disabled} onChange={event => onChange(event.currentTarget.valueAsNumber)}
    style={{ accentColor: ink.rating_accent, width: '100%', height: 44, margin: 0 }} />
}
