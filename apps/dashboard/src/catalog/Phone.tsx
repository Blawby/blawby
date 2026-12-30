import React, { useState } from 'react'
import { View } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { listPhoneCountries, parsePhone, type CountryCode } from '../../../../utils/phone'
import { SelectField, TextField, type Problem } from '../FormControls'
import type { CatalogInk } from './ink'

/**
 * A phone number as Vue's PhoneInput took it: the country's flag and calling code, chosen from a searchable list, beside the number as it is dialled there.
 * The form holds the number in E.164 once it reads as one, and what was typed, with its calling code, until it does.
 */
export default function PhoneControl({ field, value, setValue, disabled, problem, ink }: {
  field: CatalogField & { phone: NonNullable<CatalogField['phone']> }; value: string; setValue(next: string): void; disabled: boolean; problem?: Problem; ink: CatalogInk
}) {
  const countries = listPhoneCountries()
  const parsed = parsePhone(value)
  const [country, setCountry] = useState<CountryCode | ''>(() => parsed.country ?? (field.phone.country as CountryCode | undefined) ?? '')
  const dial = countries.find(entry => entry.code === country)?.dialCode ?? ''
  const [number, setNumber] = useState(() => parsed.nationalFormat ?? (value.startsWith(dial) && dial ? value.slice(dial.length).trim() : value))
  const names = new Intl.DisplayNames(undefined, { type: 'region' })
  const write = (code: CountryCode | '', typed: string) => {
    const calling = countries.find(entry => entry.code === code)?.dialCode ?? ''
    if (!typed.trim()) return setValue('')
    const read = parsePhone(typed, code ? { defaultCountry: code } : undefined)
    setValue(read.valid && read.e164 ? read.e164 : typed.trim().startsWith('+') ? typed.trim() : `${calling}${typed.trim()}`)
  }
  return <View style={{ flexDirection: 'row', gap: 8 }}>
    {/* The country control is as wide as what it reads, the code chosen or the words asking for one, and never cut short. */}
    <View style={{ flexShrink: 0 }}>
      <SelectField label={field.phone.country_label} value={country} searchLabel={field.phone.search_label} listWidth={300} disabled={disabled} ink={ink}
        placeholder={field.phone.code_label}
        choices={countries.map(entry => ({ value: entry.code, label: `${entry.emoji} ${entry.dialCode}`, description: names.of(entry.code) ?? entry.name }))}
        setValue={next => { setCountry(next as CountryCode); write(next as CountryCode, number) }} />
    </View>
    <View style={{ flex: 1 }}>
      <TextField accessibilityLabel={field.accessible_label ?? field.label} editable={!disabled} inputMode="tel" autoComplete="tel" value={number} maxLength={field.max_length}
        placeholder={field.placeholder} onChangeText={next => { setNumber(next); write(country, next) }} problem={problem} ink={ink} />
    </View>
  </View>
}
