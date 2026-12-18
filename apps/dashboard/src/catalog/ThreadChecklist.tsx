import React, { useState } from 'react'
import { Image, Pressable, ScrollView, View } from 'react-native'
import { Text } from '../Typography'
import type { ChecklistArrival, ChecklistPhoto, ChecklistSubmissionView, TaskChecklist } from '../../../../shared/turnover-checklist-types'
import { formatCalendarDate } from '../../../../utils/timezone'
import { IconButton, TextField } from '../FormControls'
import { X } from '../Glyphs'
import { Images } from '../ScreenGlyphs'
import type { DashboardHost, PickedPhoto } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import { tones } from './Rows'
import type { PhotoUploadLimit } from '../../../../shared/catalog-screen'
import type { ThreadWords } from './Thread'

/** Whose arrival a checklist's counts follow, in the app's language: "3 guests arriving Mon, Dec 21", or "No same-day arrival" where the baseline applies. */
function arrivalWords(arrival: ChecklistArrival | null, L: ThreadWords, locale: string) {
  if (!arrival) return L('cms.no_same_day_arrival')
  const day = formatCalendarDate(arrival.check_in_date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  return arrival.guests === 1 ? L('cms.one_guest_arriving_value_1', { value_1: day }) : L('cms.value_1_guests_arriving_value_2', { value_1: arrival.guests, value_2: day })
}

/** A submitted turnover checklist: progress, what is short first, each photo beside how it should look. */
export function ChecklistCard({ checklist, sentAt, locale, ink, L, view }: { checklist: ChecklistSubmissionView; sentAt: string; locale: string; ink: CatalogInk; L: ThreadWords; view(photo: ChecklistPhoto): void }) {
  const done = checklist.items.filter(item => !item.flagged).length
  const taken = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(sentAt))
  const result = (item: ChecklistSubmissionView['items'][number]) => item.type === 'confirm'
    ? (item.confirmed ? L('cms.done') : L('cms.not_done'))
    : `${L('cms.value_1_of_value_2', { value_1: item.counted ?? 0, value_2: item.required ?? 0 })}${item.shortage ? ` · ${L('cms.short_by_value_1', { value_1: item.shortage })}` : ''}`
  const complete = done === checklist.items.length
  return <View testID="turnover-checklist-card" style={{ width: '100%', maxWidth: 448, padding: 16, borderRadius: 24, backgroundColor: ink.card, gap: 8 }}>
    <Text style={{ color: ink.secondary }}>{L('cms.turnover_checklist_value_1', { value_1: arrivalWords(checklist.arrival, L, locale) })}</Text>
    <Text style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{checklist.summary}</Text>
    {/* Vue's progress: what is done of the list, green once all of it is, amber while anything is short. */}
    <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: checklist.items.length, now: done }} style={{ height: 6, borderRadius: 3, backgroundColor: ink.muted, overflow: 'hidden', marginTop: 4 }}>
      <View style={{ width: `${checklist.items.length ? done / checklist.items.length * 100 : 0}%`, height: 6, borderRadius: 3, backgroundColor: complete ? tones(ink).success : tones(ink).warning }} /></View>
    {checklist.items.map(item => <View key={item.id} style={{ gap: 6, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
        <Text style={{ color: ink.text, fontWeight: '500', flex: 1 }}>{item.title}</Text>
        <Text style={{ color: item.flagged ? ink.accent : ink.secondary }}>{result(item)}</Text>
      </View>
      {item.photo || item.reference_photo ? <View style={{ flexDirection: 'row', gap: 8 }}>
        {/* The photo taken, or Vue's muted "No photo" square where none was, beside how it should look. */}
        <View style={{ flex: 1, gap: 4 }}>
          {item.photo ? <Pressable accessibilityRole="imagebutton" accessibilityLabel={item.title} onPress={() => view(item.photo!)}><Image source={{ uri: item.photo.thumbnail_url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted }} /></Pressable>
            : <View style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.no_photo_a13be0')}</Text></View>}
          {item.photo ? <Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.taken_value_1', { value_1: taken })}</Text> : null}</View>
        {item.reference_photo ? <View style={{ flex: 1, gap: 4 }}>
          <Pressable accessibilityRole="imagebutton" accessibilityLabel={item.title} onPress={() => view(item.reference_photo!)}><Image source={{ uri: item.reference_photo.thumbnail_url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: ink.muted }} /></Pressable>
          <Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.reference')}</Text></View> : null}
      </View> : null}
    </View>)}
    {checklist.note ? <Text style={{ color: ink.text }}>{checklist.note}</Text> : null}
  </View>
}

/** Done on a turnover with a checklist: each item with its reference photo, a yes/no or a number, and a photo where required. The server checks every answer and photo and names what is missing. */
export function ChecklistSheet({ photoUpload, checklist, path, locale, host, ink, L, view, close, done }: { photoUpload: PhotoUploadLimit; checklist: TaskChecklist; path: string; locale: string; host: DashboardHost; ink: CatalogInk; L: ThreadWords
  view(photo: ChecklistPhoto): void; close(): void; done(): void }) {
  const say = useMessage()
  const [answers, setAnswers] = useState<Record<string, { confirmed?: boolean; counted?: number }>>({})
  const [photos, setPhotos] = useState<Record<string, PickedPhoto>>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const capture = host.photos?.capture
  const shortage = (item: TaskChecklist['items'][number]) => { const counted = answers[item.id]?.counted; return counted === undefined || item.required === null ? 0 : Math.max(0, item.required - counted) }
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
    const answered = checklist.items.flatMap(item => { const answer = answers[item.id]; return answer && (answer.confirmed !== undefined || answer.counted !== undefined) ? [{ id: item.id, ...answer }] : [] })
    const fields: Record<string, string> = { checklist: JSON.stringify({ items: answered }) }
    if (note.trim()) fields.note = note.trim()
    const files = Object.entries(photos).map(([id, photo]): [string, PickedPhoto] => [`photo:${id}`, photo])
    await host.photos.post(path, fields, files)
    done()
  })
  const closeWithout = () => attempt(async () => {
    await host.request(path, 'POST', note.trim() ? { note: note.trim() } : {})
    done()
  })
  const choice = (label: string, selected: boolean, onPress: () => void) => <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: selected ? ink.text : 'transparent' }}>
    <Text style={{ color: selected ? ink.background : ink.text }}>{label}</Text></Pressable>
  return <View testID="turnover-checklist-sheet" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: ink.background }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, flex: 1, fontSize: 18, fontWeight: '600' }}>{L('cms.turnover_checklist')}</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={close} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}><Text style={{ color: ink.text }}>{L('cms.cancel')}</Text></Pressable>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: ink.accent, paddingHorizontal: 16 }}>{error}</Text>}
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
      {/* Whose arrival the counts are for: "3 guests arriving Fri, Dec 20", or "No same-day arrival" where the baseline applies. */}
      <Text testID="turnover-checklist-arrival" style={{ color: ink.secondary }}>{arrivalWords(checklist.arrival, L, locale)}</Text>
      {checklist.items.map(item => <View key={item.id} style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          {item.reference_photo ? <Pressable accessibilityRole="imagebutton" accessibilityLabel={item.title} onPress={() => view(item.reference_photo!)}>
            <Image source={{ uri: item.reference_photo.thumbnail_url }} style={{ width: 64, height: 64, borderRadius: 8 }} /></Pressable> : null}
          <View style={{ flex: 1 }}><Text style={{ color: ink.text, fontSize: 16, fontWeight: '500' }}>{item.title}</Text>{item.instructions ? <Text style={{ color: ink.secondary }}>{item.instructions}</Text> : null}</View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {item.type === 'confirm' ? <>
            {choice(L('cms.done'), answers[item.id]?.confirmed === true, () => setAnswers({ ...answers, [item.id]: { confirmed: true } }))}
            {choice(L('cms.not_done'), answers[item.id]?.confirmed === false, () => setAnswers({ ...answers, [item.id]: { confirmed: false } }))}
          </> : <>
            <TextField ink={ink} accessibilityLabel={item.title} keyboardType="number-pad" value={answers[item.id]?.counted === undefined ? '' : String(answers[item.id]!.counted)}
              onChangeText={value => setAnswers({ ...answers, [item.id]: /^\d+$/.test(value) ? { counted: Number(value) } : {} })} style={{ width: 96 }} />
            <Text style={{ color: ink.secondary }}>{`/ ${item.required ?? 0}`}</Text>
            {shortage(item) > 0 ? <Text style={{ color: ink.accent, fontWeight: '500' }}>{L('cms.short_by_value_1', { value_1: shortage(item) })}</Text> : null}
          </>}
          <View style={{ marginLeft: 'auto', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
            {photos[item.id] ? <Image source={{ uri: photos[item.id]!.preview }} style={{ width: 48, height: 48, borderRadius: 8 }} /> : null}
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void pick(item.id, capture ? 'camera' : 'library')} style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: item.photo_required && !photos[item.id] ? ink.accent : ink.border }}>
              <Text style={{ color: ink.text }}>{L(photos[item.id] ? 'cms.replace_photo' : capture ? 'cms.take_photo' : item.photo_required ? 'cms.add_photo' : 'cms.photo')}</Text></Pressable>
            {capture ? <IconButton icon={Images} label={L('cms.choose_photo')} onPress={() => void pick(item.id, 'library')} disabled={busy} ink={ink} /> : null}
            {photos[item.id] ? <IconButton icon={X} label={L('cms.remove_photo')} onPress={() => remove(item.id)} disabled={busy} ink={ink} /> : null}
          </View>
        </View>
      </View>)}
      <TextField ink={ink} multiline rows={2} value={note} onChangeText={setNote} accessibilityLabel={L('cms.note')} placeholder={L('cms.note')} />
      {checklist.close_without ? <Text testID="turnover-checklist-close-without" accessibilityRole="button" style={{ color: ink.accent, textDecorationLine: 'underline' }} onPress={() => void closeWithout()}>{L('cms.close_without_the_checklist')}</Text> : null}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => void submit()} style={{ padding: 14, borderRadius: 8, backgroundColor: busy ? ink.disabled_fill : ink.text, alignItems: 'center' }}><Text style={{ color: busy ? ink.disabled : ink.background }}>{L('cms.done')}</Text></Pressable>
    </ScrollView>
  </View>
}
