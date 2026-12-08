import React, { useContext, useId, useLayoutEffect, useState, useRef } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View, useColorScheme } from 'react-native'
import { dashboardFormSchema, type DashboardForm, type DashboardFormField } from '../../../shared/dashboard-form'
import { refusedField, type DashboardHost } from './host'
import { CloseLabel } from './catalog/link'
import { newRequestId } from './requestId'
import { DateTimeField, dateKind } from './DateTimeField'
import { SaveBar, SurfaceInset, TextStep } from './SaveBar'
import { Button } from './agreement/ui'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'
import { Checkbox, FieldError, SelectField, TextField, Toggle, problemProps } from './FormControls'

function visible(f: DashboardFormField, values: Record<string, string>) {
  return f.visible_when?.every(rule => (values[rule.field] ?? '').split(',').some(value => rule.values.includes(value))) ?? true
}
function put(body: Record<string, unknown>, key: string, value: unknown) {
  const path = key.split('.')
  let target = body
  for (const part of path.slice(0, -1)) target = (target[part] ??= {}) as Record<string, unknown>
  target[path.at(-1)!] = value
}
function formBody(doc: DashboardForm, values: Record<string, string>, id: string) {
  const body: Record<string, unknown> = {}
  for (const [key, value] of Object.entries({ ...doc.form.body, ...(doc.form.idempotency_key ? { [doc.form.idempotency_key]: id } : {}) })) put(body, key, value)
  for (const field of doc.fields.filter(f => visible(f, values))) {
    const raw = values[field.key] ?? ''
    const value = field.trim ? raw.trim() : raw
    if (field.kind === 'checkboxes') put(body, field.submit!.key, value.split(','))
    else if (field.choices) {
      const choice = field.choices.find(option => option.value === value)
      if (!choice && value) throw new Error(field.label)
      for (const [key, chosen] of Object.entries(choice?.body ?? {})) put(body, key, chosen)
      if (field.submit?.format === 'entry' && value) (((body[field.submit.key] ??= {}) as Record<string, unknown>)[field.submit.entry!] = value)
    } else if (field.submit) {
      let result: string | null = value
      if (!value && field.empty_as_null) result = null
      else if (field.submit.format === 'local_end_of_day') {
        const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
        if (!parts) throw new Error(field.label)
        const date = new Date(+parts[1]!, +parts[2]! - 1, +parts[3]!, 23, 59, 59, 999)
        if (date.getFullYear() !== +parts[1]! || date.getMonth() !== +parts[2]! - 1 || date.getDate() !== +parts[3]!) throw new Error(field.label)
        result = date.toISOString()
      }
      put(body, field.submit.key, result)
    }
  }
  return body
}
/** A shown field the reader must fill and has left empty. */
const missing = (field: DashboardFormField, values: Record<string, string>) => !field.optional && !(field.trim ? (values[field.key] ?? '').trim() : values[field.key])
/** The field a refused request names: by its own key, the body key it sends, or a key its choices send. */
const named = (doc: DashboardForm, key: string) => doc.fields.find(field => field.key === key || field.submit?.key === key || field.choices?.some(choice => choice.body && key in choice.body))
function recordId(payload: unknown, key: string) {
  const row = payload && typeof payload === 'object' && (payload as Record<string, unknown>)[key]
  if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string' || !row.id) throw new Error('The server did not identify the saved record')
  return row.id
}
export function DocumentForm({ host, endpoint, close, colorScheme }: {
  colorScheme?: 'light' | 'dark'; host: DashboardHost; endpoint: string; close(path?: string, saved?: boolean): Promise<void>
}) {
  const [doc, setDoc] = useState<DashboardForm>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState('')
  // What the server said of a field it refused, by field key, until the reader edits it; and the fields a save or an edit has asked to be filled.
  const [refused, setRefused] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [identifier] = useState(newRequestId)
  const savedId = useRef<string | undefined>(undefined)
  const [confirming, setConfirming] = useState(false)
  const activeRead = useRef<AbortSignal | undefined>(undefined)
  const closeLabel = useContext(CloseLabel)
  const formId = useId()
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  useLayoutEffect(() => {
    const controller = new AbortController()
    activeRead.current = controller.signal
    host.request(endpoint, 'GET', undefined, controller.signal).then(value => {
      if (controller.signal.aborted) return
      const form = dashboardFormSchema.parse(value)
      setValues(Object.fromEntries(form.fields.map(field => [field.key, field.value])))
      setDoc(form)
    }).catch(cause => { if (!controller.signal.aborted) setFailure(String(cause)) })
    return () => controller.abort()
  }, [host, endpoint])
  async function save() {
    const signal = activeRead.current
    if (!doc || locked.current || !signal || signal.aborted) return
    const shown = doc.fields.filter(f => visible(f, values))
    if (!savedId.current && shown.some(field => missing(field, values))) { setChecked(new Set(shown.map(field => field.key))); return }
    locked.current = true
    setBusy(true)
    setFailure('')
    try {
      const { form } = doc
      if (!savedId.current) {
        const saved = await host.request(form.path, form.method, formBody(doc, values, identifier))
        savedId.current = form.record ? recordId(saved, form.record.key) : 'saved'
      }
      if (signal.aborted) return
      if (form.record) {
        const read = await host.request(form.record.readback_path_template.replace('{record_id}', encodeURIComponent(savedId.current)), 'GET', undefined, signal)
        if (signal.aborted) return
        if (recordId(read, form.record.key) !== savedId.current) throw new Error(form.error)
      }
      await close(form.return_to, true)
    } catch (cause) {
      if (signal.aborted) return
      const message = cause instanceof Error ? cause.message : String(cause)
      const key = refusedField(cause)
      const field = key && doc && !savedId.current ? named(doc, key) : undefined
      if (field) setRefused(current => ({ ...current, [field.key]: message }))
      else setFailure(message)
    } finally {
      locked.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  async function remove() {
    const target = doc?.form.delete
    if (!doc || !target || locked.current) return
    if (!confirming) { setConfirming(true); return }
    locked.current = true
    setBusy(true)
    setFailure('')
    try {
      await host.request(target.path, 'DELETE', target.body)
      await close(doc.form.return_to, true)
    } catch (cause) { setFailure(cause instanceof Error ? cause.message : String(cause)) }
    finally { locked.current = false; setBusy(false) }
  }
  // Before the form arrives, and if it never does, its Cancel still wears the platform's own theme.
  const ink = (doc?.presentation ?? dashboardPresentation)[scheme === 'dark' ? 'dark' : 'light']
  const color = ink?.text
  /** The reader's edit of a field: a refusal of its old value is gone, and from now on it says when it is left empty. */
  function edit(key: string, next: (current: string) => string) {
    setValues(v => ({ ...v, [key]: next(v[key] ?? '') }))
    setChecked(current => new Set(current).add(key))
    setRefused(({ [key]: _old, ...rest }) => rest)
  }
  async function cancel() {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try { await close(doc?.form.return_to) }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : String(cause)) }
    finally { locked.current = false; setBusy(false) }
  }
  return <Modal visible accessibilityLabel={doc?.title} animationType="slide" presentationStyle="pageSheet" onRequestClose={cancel}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: ink?.background }} contentContainerStyle={{ padding: 24, gap: 16 }}>
      {doc ? <><Text accessibilityRole="header" style={{ color, fontSize: 24, fontWeight: '600' }}>{doc.title}</Text>
        {doc.rows.map(row => <Text key={row.id} style={{ color }}>{row.label}</Text>)}
        {doc.fields.filter(f => visible(f, values)).map(field => {
          const message = refused[field.key] ?? (checked.has(field.key) && missing(field, values) ? doc.required_label : undefined)
          const problem = message ? { id: `${formId}-${field.key}-error`, message } : undefined
          return <View key={field.key} style={{ gap: 6 }}>
          <Text style={{ color }}>{field.label}</Text>
          {field.kind === 'checkboxes' ? <View role="group" accessibilityLabel={field.label} {...problemProps(problem)}>{field.choices!.map(choice =>
            <Checkbox key={choice.value} label={choice.label} description={choice.description} problem={problem} disabled={busy || Boolean(savedId.current)}
              checked={(values[field.key] ?? '').split(',').includes(choice.value)} ink={ink}
              setChecked={on => edit(field.key, current => {
                const chosen = current.split(',').filter(Boolean)
                return (on ? [...chosen, choice.value] : chosen.filter(value => value !== choice.value)).join(',')
              })} />)}</View> : field.kind === 'toggle' ? <Toggle label={field.label} problem={problem} disabled={busy || Boolean(savedId.current)}
            value={values[field.key] === 'true'} setValue={on => edit(field.key, () => String(on))} ink={ink} />
            : field.choices ? <SelectField label={field.label} value={values[field.key] ?? ''} placeholder={field.placeholder}
              choices={field.choices} problem={problem}
              disabled={busy || Boolean(savedId.current)} setValue={value => edit(field.key, () => value)} ink={ink} /> : (field.kind === 'date' || field.kind === 'time') && ink ? <DateTimeField {...dateKind(field.kind, field.today)} label={field.label} value={values[field.key] ?? ''} placeholder={field.placeholder} optional={field.optional} problem={problem}
              disabled={busy || Boolean(savedId.current)} setValue={next => edit(field.key, () => next)} ink={ink} />
            : <TextField accessibilityLabel={field.label} placeholder={field.placeholder}
            placeholderTextColor={ink?.secondary} value={values[field.key]} maxLength={field.max_length} editable={!busy && !savedId.current}
            multiline={field.kind === 'textarea'} onChangeText={text => edit(field.key, () => text)} problem={problem}
            ink={ink} />}
          <FieldError problem={problem} ink={ink} />
        </View>})}
        {doc.form.delete && !savedId.current ? <>
          {confirming ? <Text style={{ color }}>{doc.form.delete.description}</Text> : null}
          <Pressable testID="form-delete" accessibilityRole="button" disabled={busy} onPress={remove}
            style={{ padding: 14, borderColor: ink?.accent, borderWidth: 1, borderRadius: 8 }}><Text style={{ color: ink?.accent }}>{doc.form.delete.label}</Text></Pressable></> : null}
      </> : !failure && <ActivityIndicator />}
      {failure ? <Text accessibilityRole="alert" style={{ color }}>{failure}</Text> : null}
    </ScrollView>
    <View style={{ paddingHorizontal: 24, backgroundColor: ink.background }}><SurfaceInset.Provider value={24}>
      <SaveBar ink={ink} save={doc ? <Button testID="form-submit" ink={ink} primary commit busy={busy} label={doc.save_label} onPress={() => void save()} /> : null}>
        {doc?.cancel_label ?? closeLabel ? <TextStep ink={ink} disabled={busy} label={doc?.cancel_label ?? closeLabel!} onPress={() => void cancel()} /> : null}
      </SaveBar></SurfaceInset.Provider></View>
  </Modal>
}
