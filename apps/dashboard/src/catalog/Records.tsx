import React from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { IconButton, OutlineButton, TextField, ToggleRow } from '../FormControls'
import { DateTimeField, dateKind } from '../DateTimeField'
import { isValidCalendarDate } from '../../../../shared/calendar-date'
import { Plus } from '../Glyphs'
import { ArrowDown, ArrowUp, CircleMinus } from '../ScreenGlyphs'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'

type Column = NonNullable<CatalogField['records']>['columns'][number]
export type RecordRow = Record<string, string>

const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')
const parse = (text: string): RecordRow[] => { const rows = JSON.parse(text) as unknown; return Array.isArray(rows) ? rows as RecordRow[] : [] }

/** One column's typed text as the value a save sends, or `undefined` when it is not a valid one. Empty is null. */
function columnValue(column: Column, text: string): string | number | null | undefined {
  const typed = text.trim()
  if (column.kind === 'flag') return typed === '1' ? 1 : 0
  if (!typed) return null
  if (column.kind === 'text') return typed
  if (column.kind === 'choice') return column.choices?.some(choice => choice.value === typed) ? typed : undefined
  if (column.kind === 'time') return /^([01]\d|2[0-3]):[0-5]\d$/.test(typed) ? typed : undefined
  if (column.kind === 'date') return isValidCalendarDate(typed) ? typed : undefined
  if (column.kind === 'integer') return /^\d+$/.test(typed) && Number.isSafeInteger(Number(typed)) ? Number(typed) : undefined
  const match = /^(\d+)(?:\.(\d+))?$/.exec(typed)
  if (!match) return undefined
  if (column.kind === 'money') {
    const digits = column.minor_digits ?? 2
    if ((match[2]?.length ?? 0) > digits) return undefined
    const minor = Number(match[1] + (match[2] ?? '').padEnd(digits, '0'))
    return Number.isSafeInteger(minor) ? minor : undefined
  }
  const scaled = Math.round(Number(typed) * (column.scale ?? 1))
  return Number.isSafeInteger(scaled) ? scaled : undefined
}

const blank = (field: CatalogField): RecordRow => Object.fromEntries(field.records!.columns.map(column => [column.key, '']))
const empty = (field: CatalogField, row: RecordRow) => field.records!.columns.every(column => column.kind === 'flag' || !(row[column.key] ?? '').trim())

/** The rows a save sends: a row with every column empty is dropped, the row's `id` kept, and `null` for an empty optional column. */
export function recordsValue(field: CatalogField, text: string): Array<Record<string, unknown> | unknown[]> {
  if (field.records!.as_arrays) return parse(text).filter(row => !empty(field, row)).map(row => field.records!.columns.map(column => columnValue(column, row[column.key] ?? '')))
  return parse(text).filter(row => !empty(field, row)).map(row => ({
    ...(row.id ? { id: row.id } : {}),
    ...Object.fromEntries(field.records!.columns.map(column => [column.key, columnValue(column, row[column.key] ?? '')])),
  }))
}

export function recordsValid(field: CatalogField, text: string): boolean {
  if (field.disabled) return true
  const rows = parse(text).filter(row => !empty(field, row))
  return rows.length >= (field.records!.min_rows ?? 0) && rows.every(row => field.records!.columns.every(column => {
    const typed = (row[column.key] ?? '').trim()
    // A value is never earlier than the column it follows: an end date is on or after its start.
    const earliest = column.not_before ? (row[column.not_before] ?? '').trim() : ''
    return typed ? columnValue(column, typed) !== undefined && !(earliest && typed < earliest) : column.kind === 'flag' || Boolean(column.optional)
  }))
}

/** A repeating record: each row a fieldset of typed columns, with controls to remove it and to add another. */
export function RecordsControl({ field, value, setValue, disabled, ink }: { field: CatalogField; value: string; setValue(next: string): void; disabled: boolean; ink: CatalogInk }) {
  const control = field.records!
  const rows = parse(value)
  const write = (next: RecordRow[]) => setValue(JSON.stringify(next))
  // A column that follows another is emptied when that one moves past it, so a row never holds an end before its start.
  const followers = (key: string, text: string, row: RecordRow) => Object.fromEntries(control.columns.filter(column => column.not_before === key && row[column.key] && text && row[column.key]! < text).map(column => [column.key, '']))
  return <View style={{ gap: 12 }}>
    {rows.map((row, index) => <View key={row.id ?? index} role="group" accessibilityLabel={fill(control.item_label, { value_1: String(index + 1) })}
      style={{ gap: 12, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{fill(control.item_label, { value_1: String(index + 1) })}</Text>
        {!disabled ? <View style={{ flexDirection: 'row', gap: 4 }}>
          {control.move_up_label && index > 0 ? <IconButton icon={ArrowUp} label={fill(control.move_up_label, { value_1: String(index + 1) })}
            onPress={() => write(rows.map((entry, at) => at === index - 1 ? rows[index]! : at === index ? rows[index - 1]! : entry))} ink={ink} /> : null}
          {control.move_down_label && index < rows.length - 1 ? <IconButton icon={ArrowDown} label={fill(control.move_down_label, { value_1: String(index + 1) })}
            onPress={() => write(rows.map((entry, at) => at === index + 1 ? rows[index]! : at === index ? rows[index + 1]! : entry))} ink={ink} /> : null}
          <IconButton icon={CircleMinus} label={fill(control.remove_label, { value_1: control.columns[0]!.kind !== 'date' && row[control.columns[0]!.key]?.trim() || fill(control.item_label, { value_1: String(index + 1) }) })}
            onPress={() => write(rows.filter((_, at) => at !== index))} ink={ink} />
        </View> : null}
      </View>
      {control.columns.map(column => column.kind === 'flag' ? <ToggleRow key={column.key} label={column.label} hint={column.hint} disabled={disabled} value={row[column.key] === '1'} last
        setValue={on => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: on ? '1' : '' } : entry))} ink={ink} /> : column.kind === 'choice' ? <View key={column.key} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{column.label}{column.optional ? '' : ' *'}</Text>
        {column.hint ? <Text style={{ color: ink.secondary }}>{column.hint}</Text> : null}
        <View accessibilityRole="radiogroup" accessibilityLabel={column.label} style={{ flexDirection: column.choices?.some(choice => choice.description) ? 'column' : 'row', flexWrap: 'wrap', gap: 8 }}>
          {(column.choices ?? []).map(choice => { const on = row[column.key] === choice.value
            return <Pressable key={choice.value} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }} disabled={disabled}
              onPress={() => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: choice.value } : entry))}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: choice.description ? 8 : 0, borderRadius: 8, borderWidth: 1, borderColor: on ? ink.text : ink.border, backgroundColor: on ? ink.text : undefined }}>
              <Text style={{ color: on ? ink.background : ink.text }}>{choice.label}</Text>
              {choice.description ? <Text style={{ fontSize: 14, color: on ? ink.background : ink.secondary }}>{choice.description}</Text> : null}
            </Pressable> })}
        </View>
      </View> : <View key={column.key} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{column.label}{column.optional ? '' : ' *'}</Text>
        {column.hint ? <Text style={{ color: ink.secondary }}>{column.hint}</Text> : null}
        {column.kind === 'time' || column.kind === 'date' ? <DateTimeField {...dateKind(column.kind, field.today)} label={`${column.label} ${fill(control.item_label, { value_1: String(index + 1) })}`} value={row[column.key] ?? ''} disabled={disabled}
          optional={column.optional} min={column.not_before ? row[column.not_before] || undefined : undefined}
          setValue={text => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: text, ...followers(column.key, text, entry) } : entry))} ink={ink} />
        : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TextField accessibilityLabel={`${column.label} ${fill(control.item_label, { value_1: String(index + 1) })}`} editable={!disabled} value={row[column.key] ?? ''}
            inputMode={column.kind === 'text' ? 'text' : column.kind === 'integer' ? 'numeric' : 'decimal'}
            onChangeText={text => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: text } : entry))} style={{ flex: 1 }} ink={ink} />
          {column.suffix ? <Text style={{ color: ink.secondary }}>{column.suffix}</Text> : null}
        </View>}
      </View>)}
    </View>)}
    {!disabled ? <OutlineButton icon={Plus} label={control.add_label} onPress={() => write([...rows, blank(field)])} ink={ink} /> : null}
  </View>
}
