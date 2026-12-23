import React from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { changeNightPrice, stayWeekendPrice } from '../../../../shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '../../../../shared/currencies'
import { formatMinorAmount, majorAmountToMinor, minorAmount } from '../../../../shared/prices'
import { NumberStepper, TextField, type Problem } from '../FormControls'
import type { CatalogInk } from './ink'
import { useLink } from './link'
import { ValueSlider } from './ValueSlider'
import { Picture } from '../Picture'

const figureType = { fontSize: 44, lineHeight: 56, fontWeight: '600' as const }
type MoneyField = Pick<CatalogField, 'kind' | 'figure' | 'min' | 'signed' | 'zero_allowed'>

/** Money fields save minor units. A whole-currency fee saves its whole units. */
export function enteredFigureAmount(field: MoneyField, text: string): number | null {
  const money = field.figure?.money
  if (!money || !isCurrencyCode(money.currency)) return null
  return minorAmount(text.trim(), field.kind === 'number' ? 0 : currencyFractionDigits(money.currency), field.signed, field.min === 0 || field.zero_allowed, money.locale)
}

export function HeroValueEditor({ field, value, draft, change, disabled, problem, ink, go, titled }: {
  field: MoneyField & Pick<CatalogField, 'label' | 'accessible_label' | 'max' | 'optional' | 'value' | 'placeholder' | 'suffix' | 'hint'>;
  value: string; draft: Record<string, string>; change(value: string): void; disabled: boolean;
  problem?: Problem; ink: CatalogInk; go(to: string): void; titled?: boolean
}) {
  const link = useLink()
  const { range, step, consequence, help, money, signed_percent } = field.figure!
  const editorType = field.figure!.result_hero ? { ...figureType, fontSize: 24, lineHeight: 32 } : figureType
  const label = field.accessible_label ?? field.label
  const amount = value.trim() ? Number(value) : undefined
  const currency = money && isCurrencyCode(money.currency) ? money.currency : undefined
  const entered = enteredFigureAmount(field, value)
  const formatted = money && currency && entered !== null && entered >= 0
    ? formatMinorAmount(field.kind === 'number' ? majorAmountToMinor(String(entered), currency) : entered, currency, money.locale, 'omit_whole_fraction') : undefined
  // An amount at rest shows it can be changed, as Airbnb's pencil beside its per-night price.
  const mark = <View style={{ width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center' }}>
    <Picture name="i-lucide-pencil" size={16} color={ink.text} /></View>
  const display = money ? { value: formatted, style: editorType, mark: range || field.figure!.result_hero || field.kind === 'number' && step ? undefined : mark }
    : range && field.suffix === '%' ? { value: value.trim() ? `${signed_percent && amount !== undefined && amount >= 0 && !value.startsWith('+') ? '+' : ''}${value}%` : undefined, style: editorType } : undefined
  let result: string | undefined
  let unitDetail: string | undefined
  let detail = money?.caption && formatted ? money.caption.replace('{amount}', formatted) : undefined
  const previewAmount = signed_percent && !value.trim() ? 0 : amount
  const savedPercent = signed_percent && value === field.value ? consequence?.saved_percent : undefined
  if (consequence && isCurrencyCode(consequence.currency) &&
    previewAmount !== undefined && Number.isInteger(previewAmount) && (savedPercent !== undefined || !range || previewAmount >= range.min && previewAmount <= range.max)) {
    const base = 'base_price_minor' in consequence ? consequence.base_price_minor
      : minorAmount((draft[consequence.base_field] ?? '').trim(), currencyFractionDigits(consequence.currency), false, false, consequence.locale)
    const { nights } = consequence
    if (base !== null && base > 0 && Number.isSafeInteger(nights) && nights > 0) {
      const nightly = (signed_percent ? stayWeekendPrice(base, !value.trim() ? undefined : savedPercent ?? previewAmount, consequence.currency)! : changeNightPrice(base, consequence.discount ? -previewAmount : previewAmount))
      const total = nightly * nights
      if (Number.isSafeInteger(total)) {
        const formattedTotal = formatMinorAmount(total, consequence.currency, consequence.locale, 'omit_whole_fraction')
        result = formattedTotal
        unitDetail = consequence.unit_label?.replace('{amount}', formatMinorAmount(nightly, consequence.currency, consequence.locale, 'omit_whole_fraction'))
        detail = consequence.label.replace('{amount}', formattedTotal).replace('{nights}', new Intl.NumberFormat(consequence.locale).format(nights))
      }
    }
  }
  // A figure that is not drawn formatted (empty, or being typed) keeps its unit beside it: the currency's symbol on the side the workspace's locale
  // writes it, or the field's own unit.
  const currencyPart = money && currency ? new Intl.NumberFormat(money.locale, { style: 'currency', currency }).formatToParts(0) : undefined
  const symbol = currencyPart?.find(part => part.type === 'currency')?.value
  const symbolFirst = currencyPart ? currencyPart.findIndex(part => part.type === 'currency') < currencyPart.findIndex(part => part.type === 'integer') : false
  // An empty figure whose placeholder is words, as "Not set", counts no units.
  const unitText = symbol ?? (!value && field.placeholder ? undefined : field.suffix)
  const unitShown = unitText && !display?.value ? <Text aria-hidden style={{ color: ink.secondary, fontSize: 18, lineHeight: 26 }}>{unitText}</Text> : null
  const unit = symbolFirst ? null : unitShown
  const leading = symbolFirst ? unitShown : null
  const stepper = { label, value, setValue: change, optional: field.optional, placeholder: field.placeholder ?? '0', disabled, problem, ink,
    figure: editorType, unit, display, parseNumber: money ? (text: string) => enteredFigureAmount(field, text) : undefined }
  const editor = <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%' }}>
    {leading}
    <TextField ink={ink} frame="plain" accessibilityLabel={label} aria-required={!field.optional} inputMode="decimal" value={value} display={display}
      placeholder={field.placeholder ?? '0'} editable={!disabled} onChangeText={change} problem={problem}
      style={{ ...editorType, flexShrink: 1, width: display ? 292 : undefined, minWidth: 56, maxWidth: '100%', paddingHorizontal: 4, paddingVertical: 0, textAlign: 'center',
        ...(!value && field.placeholder && { fontSize: 18, lineHeight: 28 }) }} />
    {unit}
  </View>
  return <View style={{ alignItems: 'center', gap: 12, paddingVertical: 16, ...(money ? { minHeight: 320, justifyContent: 'center' as const } : {}) }}>
    {titled ? null : <Text style={{ color: ink.secondary, textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{field.label}</Text>}
    {field.figure?.result_hero && result ? <View style={{ minHeight: 280, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <Text testID="figure-result" style={{ ...figureType, color: ink.text, textAlign: 'center' }}>{result}</Text>
      {[detail, unitDetail].filter(Boolean).map(text => <Text key={text} style={{ color: ink.secondary, textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{text}</Text>)}
    </View> : null}
    {range ? <ValueSlider {...stepper} min={range.min} max={range.max} stepSize={range.step} editor={editor} suffix={field.suffix}
      position={amount !== undefined && Number.isFinite(amount) ? Math.min(range.max, Math.max(range.min, amount)) : range.initial ?? range.min} />
      : field.kind === 'number' && step ? <NumberStepper {...stepper} min={field.min} max={field.max} stepSize={step} /> : editor}
    {[field.figure?.result_hero ? undefined : detail, field.hint].filter(Boolean).map((text, index) => <Text key={index} style={{ color: ink.secondary, textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{text}</Text>)}
    {help ? <Pressable {...link(help.to, () => go(help.to))} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{help.label}</Text>
    </Pressable> : null}
  </View>
}
