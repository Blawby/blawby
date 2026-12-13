import React from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { changeNightPrice } from '../../../../shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '../../../../shared/currencies'
import { formatMinorAmount } from '../../../../shared/prices'
import { NumberStepper, TextField, type Problem } from '../FormControls'
import { fontStyle } from '../fonts'
import type { CatalogInk } from './ink'
import { useLink } from './link'
import { ValueSlider } from './ValueSlider'

const figureType = { fontSize: 44, lineHeight: 56, ...fontStyle('Poppins', 600) }

export function HeroValueEditor({ field, value, draft, change, check, disabled, problem, ink, go, titled }: {
  field: Pick<CatalogField, 'label' | 'accessible_label' | 'kind' | 'min' | 'max' | 'optional' | 'placeholder' | 'suffix' | 'hint' | 'figure'>;
  value: string; draft: Record<string, string>; change(value: string): void; check?(): void; disabled: boolean;
  problem?: Problem; ink: CatalogInk; go(to: string): void; titled?: boolean
}) {
  const link = useLink()
  const { range, step, consequence, help, money } = field.figure!
  const label = field.accessible_label ?? field.label
  const amount = value.trim() ? Number(value) : undefined
  const currency = money && isCurrencyCode(money.currency) ? money.currency : undefined
  const minor = currency && amount !== undefined ? Math.round(amount * 10 ** currencyFractionDigits(currency)) : undefined
  const formatted = money && currency && minor !== undefined && Number.isSafeInteger(minor) && minor >= 0
    ? formatMinorAmount(minor, currency, money.locale, 'omit_whole_fraction', 'narrowSymbol') : undefined
  const display = money ? { value: formatted, style: figureType }
    : range && field.suffix === '%' ? { value: value.trim() ? `${value}%` : undefined, style: figureType } : undefined
  let detail = money?.caption && formatted ? money.caption.replace('{amount}', formatted) : undefined
  if (consequence && isCurrencyCode(consequence.currency) &&
    amount !== undefined && Number.isInteger(amount) && (!range || amount >= range.min && amount <= range.max)) {
    const base = 'base_price_minor' in consequence ? consequence.base_price_minor
      : Math.round(Number(draft[consequence.base_field]?.trim().replace(',', '.')) * 10 ** currencyFractionDigits(consequence.currency))
    if (base !== null && Number.isSafeInteger(base) && base > 0) {
      const total = changeNightPrice(base, consequence.discount ? -amount : amount) * consequence.nights
      if (Number.isSafeInteger(total)) detail = consequence.label.replace('{amount}', formatMinorAmount(total, consequence.currency, consequence.locale, 'omit_whole_fraction', 'narrowSymbol'))
    }
  }
  const unit = !display && field.suffix && value.trim() ? <Text aria-hidden style={{ color: ink.secondary, fontSize: 18, lineHeight: 26 }}>{field.suffix}</Text> : null
  return <View style={{ alignItems: 'center', gap: 12, paddingVertical: 16 }}>
    {titled ? null : <Text style={{ color: ink.secondary, textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{field.label}</Text>}
    {field.kind === 'number' && step && !range
      ? <NumberStepper label={label} value={value} setValue={change} min={field.min} max={field.max} optional={field.optional}
        placeholder={field.placeholder} disabled={disabled} problem={problem} ink={ink} stepSize={step} figure={figureType}
        unit={unit} display={display} onBlur={check} />
      : <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%' }}>
        <TextField ink={ink} frame="plain" accessibilityLabel={label} aria-required={!field.optional} inputMode="decimal" value={value} display={display}
          placeholder={field.placeholder} editable={!disabled} onChangeText={change} onBlur={check} problem={problem}
          style={{ ...figureType, flexShrink: 1, width: display ? 292 : undefined, minWidth: 56, maxWidth: '100%', paddingHorizontal: 4, paddingVertical: 0, textAlign: 'center',
            ...(!value && field.placeholder && { fontSize: 18, lineHeight: 28 }) }} />
        {unit}
      </View>}
    {range ? <View style={{ width: '100%', maxWidth: 420 }}>
      <ValueSlider label={label} disabled={disabled} min={range.min} max={range.max} step={range.step}
        value={amount !== undefined && Number.isFinite(amount) ? Math.min(range.max, Math.max(range.min, amount)) : range.initial ?? range.min}
        onChange={next => change(String(next))} ink={ink} />
      <View aria-hidden style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: ink.secondary }}>{range.min}{field.suffix}</Text>
        <Text style={{ color: ink.secondary }}>{range.max}{field.suffix}</Text>
      </View>
    </View> : null}
    {[detail, field.hint].filter(Boolean).map((text, index) => <Text key={index} style={{ color: ink.secondary, textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{text}</Text>)}
    {help ? <Pressable {...link(help.to, () => go(help.to))} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{help.label}</Text>
    </Pressable> : null}
  </View>
}
