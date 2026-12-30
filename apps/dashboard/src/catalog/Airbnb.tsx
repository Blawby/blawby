import React, { useEffect, useState } from 'react'
import { Platform, Pressable, useWindowDimensions, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { AIRBNB_ONLY_FIELD_KEYS, type AirbnbOnlyField } from '../../../../shared/catalog-routes'
import type { DashboardHost } from '../host'
import type { CatalogInk } from './ink'

export interface Unsynced { field: AirbnbOnlyField; airbnb_url: string; locked: boolean; help_url?: string; context?: Record<string, unknown> }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The changes a save made that Airbnb does not receive, as the home, product or save itself reports them. */
export function unsyncedOf(response: unknown): Unsynced[] {
  if (!isRecord(response)) return []
  const entries = [response.airbnb_unsynced, isRecord(response.product) ? response.product.airbnb_unsynced : undefined].find(Array.isArray)
  return (entries ?? []).filter((entry): entry is Unsynced => isRecord(entry) && (AIRBNB_ONLY_FIELD_KEYS as readonly unknown[]).includes(entry.field) && typeof entry.airbnb_url === 'string' && typeof entry.locked === 'boolean')
}

/** ChatGPT's browser extension exposes this image to every page; Claude's names its files by build, so it is not detected. */
const CHATGPT_EXTENSION_IMAGE = 'chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/images/cursor-chat.png'

/** Whether ChatGPT's browser extension is installed: the image loads only where it is. Not loading is the answer "not installed". */
function useChatGptExtension(probe: boolean) {
  const [installed, setInstalled] = useState(false)
  useEffect(() => {
    if (!probe || typeof Image === 'undefined') return
    const image = new Image()
    image.onload = () => setInstalled(true)
    image.src = CHATGPT_EXTENSION_IMAGE
    return () => { image.onload = null }
  }, [probe])
  return installed
}

/** The owner makes the same change on Airbnb, unlocking the field first when Airbnb has it locked: on a computer their assistant does it in the
 * browser, or they do it themselves on Airbnb with the field's help beside them. */
export function AirbnbNotice({ notice, entries, host, ink, done }: { notice: NonNullable<CatalogScreenDocument['airbnb_notice']>; entries: Unsynced[]; host: DashboardHost; ink: CatalogInk; done(): void }) {
  const first = entries.find(entry => entry.locked) ?? entries[0]!
  const { width } = useWindowDimensions()
  const computer = Platform.OS === 'web' && width >= 768
  const extended = useChatGptExtension(computer)
  const open = (to: string) => void host.openRoute({ to, presentation: 'external' })
  const labels = entries.map(({ field }) => field === 'date_cancellation_policy' ? notice.date_cancellation_policy_label : notice.fields[field])
  if (labels.some(label => label === undefined)) throw new Error('The Airbnb notice has no label for a saved field')
  const fields = new Intl.ListFormat(notice.locale, { type: 'conjunction' }).format([...new Set(labels as string[])])
  // The assistant is given only what this save changed, by the names its airbnb_finish uses.
  const context = entries.flatMap(entry => entry.context ? [entry.context] : [])
  const fieldsToUpdate = [...new Set(entries.map(entry => entry.field))].join(', ')
  const datePolicyPrompt = notice.date_cancellation_policy_prompt
  if (context.length && !datePolicyPrompt) throw new Error('The Airbnb notice has no prompt for the selected dates')
  const prompt = context.length ? `${datePolicyPrompt}\n${JSON.stringify(context)}` : notice.prompt.replace('{value_2}', fieldsToUpdate)
  const button = (label: string, onPress: () => void) => <Pressable key={label} accessibilityRole="button" onPress={onPress} style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}><Text style={{ color: ink.text }}>{label}</Text></Pressable>
  // A Pressable, so Enter opens a link on the web as a click does.
  const link = (label: string, onPress: () => void) => <Pressable key={label} accessibilityRole="link" onPress={onPress}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{label}</Text></Pressable>
  return <View accessibilityRole="alert" style={{ gap: 8, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
    <Text style={{ color: ink.text, fontWeight: '600' }}>{notice.title}</Text>
    <Text style={{ color: ink.secondary }}>{notice.body.replace('{value_1}', fields)}</Text>
    {first.locked ? <Text style={{ color: ink.secondary }}>{notice.locked}</Text> : null}
    {computer ? <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{notice.assistants.map(assistant => button(assistant.label, () => open(assistant.chat + encodeURIComponent(prompt))))}</View>
      <Text style={{ color: ink.secondary }}>{notice.review}</Text>
      {extended ? null : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}><Text style={{ color: ink.secondary }}>{notice.extension.text}</Text>{notice.extension.links.map(store => link(store.label, () => open(store.url)))}</View>}
    </> : <Text style={{ color: ink.secondary }}>{notice.desktop_only}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      {link(notice.diy_label, () => open(first.airbnb_url))}
      {first.help_url ? link(notice.help_label, () => open(first.help_url!)) : null}
    </View>
    <View style={{ flexDirection: 'row' }}>{button(notice.done_label, done)}</View>
  </View>
}
