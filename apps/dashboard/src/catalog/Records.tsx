import React from 'react'
import { Pressable, Switch, Text, TextInput, View } from 'react-native'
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
  return field.disabled || parse(text).filter(row => !empty(field, row)).every(row => field.records!.columns.every(column => {
    const typed = (row[column.key] ?? '').trim()
    return typed ? columnValue(column, typed) !== undefined : column.kind === 'flag' || Boolean(column.optional)
  }))
}

/** A repeating record: each row a fieldset of typed columns, with controls to remove it and to add another. */
export function RecordsControl({ field, value, setValue, disabled, ink }: { field: CatalogField; value: string; setValue(next: string): void; disabled: boolean; ink: CatalogInk }) {
  const control = field.records!
  const rows = parse(value)
  const write = (next: RecordRow[]) => setValue(JSON.stringify(next))
  return <View style={{ gap: 12 }}>
    {rows.map((row, index) => <View key={row.id ?? index} role="group" accessibilityLabel={fill(control.item_label, { value_1: String(index + 1) })}
      style={{ gap: 12, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{fill(control.item_label, { value_1: String(index + 1) })}</Text>
        {!disabled && control.move_up_label && control.move_down_label ? <View style={{ flexDirection: 'row', gap: 16 }}>
          {index > 0 ? <Pressable accessibilityRole="button" accessibilityLabel={fill(control.move_up_label, { value_1: String(index + 1) })}
            onPress={() => write(rows.map((entry, at) => at === index - 1 ? rows[index]! : at === index ? rows[index - 1]! : entry))}><Text style={{ color: ink.text }}>↑</Text></Pressable> : null}
          {index < rows.length - 1 ? <Pressable accessibilityRole="button" accessibilityLabel={fill(control.move_down_label, { value_1: String(index + 1) })}
            onPress={() => write(rows.map((entry, at) => at === index + 1 ? rows[index]! : at === index ? rows[index + 1]! : entry))}><Text style={{ color: ink.text }}>↓</Text></Pressable> : null}
        </View> : null}
        {!disabled ? <Pressable accessibilityRole="button" accessibilityLabel={fill(control.remove_label, { value_1: row[control.columns[0]!.key]?.trim() || fill(control.item_label, { value_1: String(index + 1) }) })}
          onPress={() => write(rows.filter((_, at) => at !== index))}><Text style={{ color: ink.accent }}>×</Text></Pressable> : null}
      </View>
      {control.columns.map(column => column.kind === 'flag' ? <View key={column.key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ color: ink.text, flex: 1 }}>{column.label}</Text>
        <Switch accessibilityLabel={column.label} disabled={disabled} value={row[column.key] === '1'}
          onValueChange={on => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: on ? '1' : '' } : entry))} />
      </View> : column.kind === 'choice' ? <View key={column.key} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{column.label}{column.optional ? '' : ' *'}</Text>
        {column.hint ? <Text style={{ color: ink.secondary }}>{column.hint}</Text> : null}
        <View accessibilityRole="radiogroup" accessibilityLabel={column.label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(column.choices ?? []).map(choice => { const on = row[column.key] === choice.value
            return <Pressable key={choice.value} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }} disabled={disabled}
              onPress={() => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: choice.value } : entry))}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: on ? ink.text : ink.border, backgroundColor: on ? ink.text : undefined }}>
              <Text style={{ color: on ? ink.background : ink.text }}>{choice.label}</Text></Pressable> })}
        </View>
      </View> : <View key={column.key} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{column.label}{column.optional ? '' : ' *'}</Text>
        {column.hint ? <Text style={{ color: ink.secondary }}>{column.hint}</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TextInput accessibilityLabel={`${column.label} ${fill(control.item_label, { value_1: String(index + 1) })}`} editable={!disabled} value={row[column.key] ?? ''}
            inputMode={column.kind === 'text' || column.kind === 'time' ? 'text' : column.kind === 'integer' ? 'numeric' : 'decimal'}
            onChangeText={text => write(rows.map((entry, at) => at === index ? { ...entry, [column.key]: text } : entry))}
            style={{ flex: 1, minHeight: 44, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border, color: ink.text }} />
          {column.suffix ? <Text style={{ color: ink.secondary }}>{column.suffix}</Text> : null}
        </View>
      </View>)}
    </View>)}
    {!disabled ? <Pressable accessibilityRole="button" onPress={() => write([...rows, blank(field)])} style={{ alignSelf: 'flex-start', padding: 12 }}>
      <Text style={{ color: ink.accent }}>{control.add_label}</Text></Pressable> : null}
  </View>
}
