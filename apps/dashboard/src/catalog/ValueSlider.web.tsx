import React from 'react'
import { View } from 'react-native'
import { Text } from '../Typography'
import type { ValueSliderProps } from './ValueSlider'

export function ValueSlider({ label, position, min, max, stepSize, disabled, setValue, ink, suffix, editor }: ValueSliderProps) {
  return <>
    {editor}
    <View style={{ width: '100%', maxWidth: 420 }}>
      <input type="range" aria-label={label} min={min} max={max} step={stepSize} value={position}
        disabled={disabled} onChange={event => setValue(String(event.currentTarget.valueAsNumber))}
        style={{ accentColor: ink.rating_accent, width: '100%', height: 44, margin: 0 }} />
      <View aria-hidden style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: ink.secondary }}>{min}{suffix}</Text>
        <Text style={{ color: ink.secondary }}>{max}{suffix}</Text>
      </View>
    </View>
  </>
}
