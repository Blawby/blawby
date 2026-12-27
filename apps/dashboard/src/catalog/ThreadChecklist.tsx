import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native'
import { Text } from '../Typography'
import { FieldScroll } from '../KeyboardSpace'
import type { ChecklistArrival, ChecklistPhoto, ChecklistSubmissionView, TaskChecklist } from '../../../../shared/turnover-checklist-types'
import { formatCalendarDate } from '../../../../utils/timezone'
import { IconButton, TextField } from '../FormControls'
import { X } from '../Glyphs'
import { Images } from '../ScreenGlyphs'
import type { DashboardHost, PickedPhoto } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import type { PhotoUploadLimit } from '../../../../shared/catalog-screen'
import type { ThreadWords } from './Thread'

/** Whose arrival a checklist's counts follow, in the app's language: "3 guests arriving Mon, Dec 21", or "No same-day arrival" where the baseline applies. */
function arrivalWords(arrival: ChecklistArrival | null, L: ThreadWords, locale: string) {
  if (!arrival) return L('cms.no_same_day_arrival')
  const day = formatCalendarDate(arrival.check_in_date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  return arrival.guests === 1 ? L('cms.one_guest_arriving_value_1', { value_1: day }) : L('cms.value_1_guests_arriving_value_2', { value_1: arrival.guests, value_2: day })
}

/** One answer as the checklist reads it: Done or Not done, or the count against what was required and what it is short by. */
function resultWords(item: ChecklistSubmissionView['items'][number], L: ThreadWords) {
  if (item.type === 'confirm') return item.confirmed ? L('cms.done') : L('cms.not_done')
  const count = L('cms.value_1_of_value_2', { value_1: item.counted, value_2: item.required })
  return item.shortage ? `${count} · ${L('cms.short_by_value_1', { value_1: item.shortage })}` : count
}

/** A checklist over the conversation: its title, a close, and what it holds. */
function ChecklistFrame({ testID, close, closeLabel, busy = false, ink, L, children }: { testID: string; close(): void; closeLabel: string; busy?: boolean; ink: CatalogInk; L: ThreadWords; children: React.ReactNode }) {
  return <View testID={testID} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: ink.background }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, flex: 1, fontSize: 18, fontWeight: '600' }}>{L('cms.turnover_checklist')}</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={close} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}><Text style={{ color: ink.text }}>{closeLabel}</Text></Pressable>
    </View>
    {children}
  </View>
}

/** A submitted turnover checklist in the conversation: that it was submitted, its summary and photo count, the first thing short, and View checklist. */
export function ChecklistCard({ checklist, ink, L, open }: { checklist: ChecklistSubmissionView; ink: CatalogInk; L: ThreadWords; open(): void }) {
  const flagged = checklist.items.find(item => item.flagged)
  const photos = checklist.items.filter(item => item.photo).length
  return <View testID="turnover-checklist-card" style={{ width: '100%', maxWidth: 448, padding: 16, borderRadius: 24, backgroundColor: ink.card, gap: 4 }}>
    <Text style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{L('cms.checklist_submitted')}</Text>
    <Text style={{ color: ink.secondary }}>{photos ? `${checklist.summary} · ${L('cms.checklist_photo_count', { value_1: photos })}` : checklist.summary}</Text>
    {flagged ? <Text style={{ color: ink.text, marginTop: 4 }}>{`${flagged.title} `}<Text style={{ color: ink.accent }}>{`· ${resultWords(flagged, L)}`}</Text></Text> : null}
    <Pressable testID="turnover-checklist-view" accessibilityRole="button" onPress={open} style={{ alignSelf: 'flex-start', paddingVertical: 8, marginTop: 4 }}>
      <Text style={{ color: ink.text, fontWeight: '600' }}>{`${L('cms.view_checklist')} ›`}</Text></Pressable>
  </View>
}

/** View checklist: each item as answered, its photo beside how it should look, the note, and for the host a message to the cleaner who submitted it.
 * `taken` is the message's own time as the conversation says it: the photos arrive with Done. */
export function ChecklistDetail({ checklist, taken, assignee, locale, ink, L, view, close, message }: { checklist: ChecklistSubmissionView; taken: string; assignee?: string; locale: string; ink: CatalogInk; L: ThreadWords
  view(photo: ChecklistPhoto): void; close(): void; message(name: string): void }) {
  return <ChecklistFrame testID="turnover-checklist-detail" close={close} closeLabel={L('cms.close')} ink={ink} L={L}>
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
      <Text style={{ color: ink.secondary }}>{arrivalWords(checklist.arrival, L, locale)}</Text>
      {checklist.items.map(item => <View key={item.id} style={{ gap: 6, paddingVertical: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ color: ink.text, fontWeight: '500', flex: 1 }}>{item.title}</Text>
          <Text style={{ color: item.flagged ? ink.accent : ink.secondary }}>{resultWords(item, L)}</Text>
        </View>
        {item.photo || item.reference_photo ? <View style={{ flexDirection: 'row', gap: 8 }}>
          {/* The photo taken, or a muted "No photo" square where none was, beside how it should look. */}
          <View style={{ flex: 1, gap: 4 }}>
            {item.photo ? <Pressable accessibilityRole="imagebutton" accessibilityLabel={item.title} onPress={() => view(item.photo!)}><Image source={{ uri: item.photo.thumbnail_url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted }} /></Pressable>
              : <View style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.no_photo_a13be0')}</Text></View>}
            {item.photo ? <Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.taken_value_1', { value_1: taken })}</Text> : null}</View>
          {item.reference_photo ? <View style={{ flex: 1, gap: 4 }}>
            <Pressable accessibilityRole="imagebutton" accessibilityLabel={L('cms.how_value_1_should_look', { value_1: item.title })} onPress={() => view(item.reference_photo!)}><Image source={{ uri: item.reference_photo.thumbnail_url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted }} /></Pressable>
            <Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.reference')}</Text></View> : null}
        </View> : null}
      </View>)}
      {checklist.note ? <Text style={{ color: ink.text }}>{checklist.note}</Text> : null}
      {assignee ? <Pressable testID="turnover-checklist-message" accessibilityRole="button" onPress={() => message(assignee)} style={{ marginTop: 8, padding: 14, borderRadius: 8, backgroundColor: ink.text, alignItems: 'center' }}>
        <Text style={{ color: ink.background }}>{L('cms.message_value_1', { value_1: assignee })}</Text></Pressable> : null}
    </ScrollView>
  </ChecklistFrame>
}

/** Open checklist on a turnover: one item at a time with its reference photo, a yes/no or a count, and a photo where required; then Review checklist, a note and Submit. The server checks every answer and photo and names what is missing. */
export function ChecklistSheet({ photoUpload, checklist, path, locale, host, ink, L, view, close, done }: { photoUpload: PhotoUploadLimit; checklist: TaskChecklist; path: string; locale: string; host: DashboardHost; ink: CatalogInk; L: ThreadWords
  view(photo: ChecklistPhoto): void; close(): void; done(): void }) {
  const say = useMessage()
  const [answers, setAnswers] = useState<Record<string, { confirmed?: boolean; counted?: number }>>({})
  const [photos, setPhotos] = useState<Record<string, PickedPhoto>>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [step, setStep] = useState(0)
  const capture = host.photos?.capture
  const total = checklist.items.length + 1
  const current = checklist.items[step]
  const review = step === checklist.items.length
  const answered = (item: TaskChecklist['items'][number]) => {
    const answer = answers[item.id]
    return (item.type === 'confirm' ? answer?.confirmed !== undefined : Number.isSafeInteger(answer?.counted)) && (!item.photo_required || Boolean(photos[item.id]))
  }
  const shortage = (item: TaskChecklist['items'][number]) => { const counted = answers[item.id]?.counted; return item.type !== 'count' || counted === undefined ? 0 : Math.max(0, item.required - counted) }
  const go = (index: number) => { setError(''); setStep(index) }
  const attempt = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError('')
    try { await work() } catch (cause) { setError(say(cause)) } finally { setBusy(false) }
  }
  const pick = (id: string, source: 'camera' | 'library') => attempt(async () => {
    const picked = source === 'camera'
      ? await capture?.(photoUpload, {
        permissionDenied: L('cms.camera_access_is_required_to_take_a_photo'),
        unavailable: L('cms.the_camera_could_not_be_opened_choose_a_photo_instead'),
      })
      : await host.photos?.pick(photoUpload, 1)
    if (!picked) throw new Said(L('cms.the_photo_could_not_be_read'))
    const { photos: [chosen], refused } = picked
    if (refused.length) throw new Said(refused.join(' '))
    if (chosen) setPhotos(current => ({ ...current, [id]: chosen }))
  })
  const remove = (id: string) => setPhotos(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
  const submit = () => attempt(async () => {
    if (!host.photos) throw new Said(L('cms.the_photo_could_not_be_read'))
    const given = checklist.items.flatMap(item => { const answer = answers[item.id]; return answer && (answer.confirmed !== undefined || answer.counted !== undefined) ? [{ id: item.id, ...answer }] : [] })
    const fields: Record<string, string> = { checklist: JSON.stringify({ items: given }) }
    if (note.trim()) fields.note = note.trim()
    const files = Object.entries(photos).map(([id, photo]): [string, PickedPhoto] => [`photo:${id}`, photo])
    await host.photos.post(path, fields, files)
    done()
  })
  const closeWithout = () => attempt(async () => {
    await host.request(path, 'POST', note.trim() ? { note: note.trim() } : {})
    done()
  })
  // Continue moves on once the item is answered; a count left empty, or a required photo not taken, says so.
  const advance = () => {
    if (review) { void submit(); return }
    if (!current) return
    if (answered(current)) go(step + 1)
    else setError(current.photo_required && !photos[current.id] ? L('cms.photo_required') : L('cms.checklist_enter_count'))
  }
  const blocked = busy || (!review && current !== undefined && current.type !== 'count' && !answered(current))
  // Review follows every item answered; a count not entered draws no count.
  const result = (item: TaskChecklist['items'][number]) => {
    if (item.type === 'confirm') return answers[item.id]?.confirmed ? L('cms.done') : L('cms.not_done')
    const counted = answers[item.id]?.counted
    if (counted === undefined) return ''
    return `${L('cms.value_1_of_value_2', { value_1: counted, value_2: item.required })}${shortage(item) > 0 ? ` · ${L('cms.short_by_value_1', { value_1: shortage(item) })}` : ''}`
  }
  const choice = (label: string, selected: boolean, onPress: () => void) => <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: selected ? ink.text : 'transparent' }}>
    <Text style={{ color: selected ? ink.background : ink.text }}>{label}</Text></Pressable>
  return <ChecklistFrame testID="turnover-checklist-sheet" close={close} closeLabel={L('cms.cancel')} busy={busy} ink={ink} L={L}>
    {!!error && <Text accessibilityRole="alert" style={{ color: ink.accent, paddingHorizontal: 16 }}>{error}</Text>}
    <FieldScroll contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
      <View style={{ gap: 6 }}>
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: total, now: step + 1 }} style={{ height: 6, borderRadius: 3, backgroundColor: ink.muted, overflow: 'hidden' }}>
          <View style={{ width: `${(step + 1) / total * 100}%`, height: 6, borderRadius: 3, backgroundColor: ink.text }} /></View>
        <Text testID="turnover-checklist-step" style={{ color: ink.secondary }}>{L('cms.checklist_step', { step: step + 1, total })}</Text>
        {/* Whose arrival the counts are for: "3 guests arriving Fri, Dec 20", or "No same-day arrival" where the baseline applies. */}
        <Text testID="turnover-checklist-arrival" style={{ color: ink.secondary }}>{arrivalWords(checklist.arrival, L, locale)}</Text>
      </View>
      {current ? <View key={current.id} style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          {current.reference_photo ? <Pressable accessibilityRole="imagebutton" accessibilityLabel={L('cms.how_value_1_should_look', { value_1: current.title })} onPress={() => view(current.reference_photo!)}>
            <Image source={{ uri: current.reference_photo.thumbnail_url }} style={{ width: 64, height: 64, borderRadius: 8 }} /></Pressable> : null}
          <View style={{ flex: 1 }}><Text style={{ color: ink.text, fontSize: 16, fontWeight: '500' }}>{current.title}</Text>{current.instructions ? <Text style={{ color: ink.secondary }}>{current.instructions}</Text> : null}</View>
        </View>
        {current.photo_required ? <Text style={{ color: ink.secondary }}>{photos[current.id] ? L('cms.checklist_photo_attached') : L('cms.photo_required')}</Text> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {current.type === 'confirm' ? <>
            {choice(L('cms.done'), answers[current.id]?.confirmed === true, () => setAnswers({ ...answers, [current.id]: { confirmed: true } }))}
            {choice(L('cms.not_done'), answers[current.id]?.confirmed === false, () => setAnswers({ ...answers, [current.id]: { confirmed: false } }))}
          </> : <>
            <TextField ink={ink} accessibilityLabel={current.title} keyboardType="number-pad" value={answers[current.id]?.counted === undefined ? '' : String(answers[current.id]!.counted)}
              onChangeText={value => setAnswers({ ...answers, [current.id]: /^\d+$/.test(value) ? { counted: Number(value) } : {} })} style={{ width: 96 }} />
            <Text style={{ color: ink.secondary }}>{`/ ${current.required}`}</Text>
            {shortage(current) > 0 ? <Text style={{ color: ink.accent, fontWeight: '500' }}>{L('cms.short_by_value_1', { value_1: shortage(current) })}</Text> : null}
          </>}
          <View style={{ marginLeft: 'auto', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
            {photos[current.id] ? <Image source={{ uri: photos[current.id]!.preview }} style={{ width: 48, height: 48, borderRadius: 8 }} /> : null}
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void pick(current.id, capture ? 'camera' : 'library')} style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: current.photo_required && !photos[current.id] ? ink.accent : ink.border }}>
              <Text style={{ color: ink.text }}>{L(photos[current.id] ? 'cms.replace_photo' : capture ? 'cms.take_photo' : current.photo_required ? 'cms.add_photo' : 'cms.photo')}</Text></Pressable>
            {capture ? <IconButton icon={Images} label={L('cms.choose_photo')} onPress={() => void pick(current.id, 'library')} disabled={busy} ink={ink} /> : null}
            {photos[current.id] ? <IconButton icon={X} label={L('cms.remove_photo')} onPress={() => remove(current.id)} disabled={busy} ink={ink} /> : null}
          </View>
        </View>
      </View> : <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, fontWeight: '600' }}>{L('cms.review_checklist')}</Text>
        {checklist.items.map((item, index) => <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: ink.text, fontWeight: '500' }}>{item.title}</Text>
            <Text style={{ color: shortage(item) > 0 ? ink.accent : ink.secondary }}>{result(item)}</Text>
          </View>
          {photos[item.id] ? <Image source={{ uri: photos[item.id]!.preview }} style={{ width: 48, height: 48, borderRadius: 8 }} /> : null}
          <Pressable accessibilityRole="button" accessibilityLabel={L('cms.edit_value_1', { value_1: item.title })} disabled={busy} onPress={() => go(index)} style={{ padding: 10 }}>
            <Text style={{ color: ink.text, fontWeight: '600' }}>{L('cms.edit')}</Text></Pressable>
        </View>)}
        <TextField ink={ink} multiline rows={2} value={note} onChangeText={setNote} accessibilityLabel={L('cms.note')} placeholder={L('cms.anything_the_host_should_know')} />
      </View>}
      {step === 0 && checklist.close_without ? <Text testID="turnover-checklist-close-without" accessibilityRole="button" style={{ color: ink.accent, textDecorationLine: 'underline' }} onPress={() => void closeWithout()}>{L('cms.close_without_the_checklist')}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {step > 0 ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => go(step - 1)} style={{ padding: 14, borderRadius: 8, borderWidth: 1, borderColor: ink.border, alignItems: 'center' }}><Text style={{ color: ink.text }}>{L('cms.back')}</Text></Pressable> : null}
        <Pressable testID="turnover-checklist-continue" accessibilityRole="button" aria-busy={review && busy} disabled={blocked} onPress={advance}
          style={{ flex: 1, padding: 14, borderRadius: 8, backgroundColor: blocked ? ink.disabled_fill : ink.text, flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center' }}>
          {review && busy ? <ActivityIndicator color={ink.disabled} /> : null}
          <Text style={{ flexShrink: 1, color: blocked ? ink.disabled : ink.background }}>{review ? L('cms.submit_checklist') : L('cms.continue')}</Text>
        </Pressable>
      </View>
    </FieldScroll>
  </ChecklistFrame>
}
