import React from 'react'
import Slider from '@react-native-community/slider'
import type { CatalogInk } from './ink'

export type ValueSliderProps = {
  label: string; value: number; min: number; max: number; step: number; disabled: boolean; onChange(value: number): void; ink: CatalogInk
}

export function ValueSlider({ label, value, min, max, step, disabled, onChange, ink }: ValueSliderProps) {
  return <Slider accessibilityLabel={label} accessibilityRole="adjustable" style={{ width: '100%', height: 44 }}
    disabled={disabled} minimumValue={min} maximumValue={max} step={step} value={value} onValueChange={onChange}
    minimumTrackTintColor={ink.text} maximumTrackTintColor={ink.border} thumbTintColor={ink.text} />
}
