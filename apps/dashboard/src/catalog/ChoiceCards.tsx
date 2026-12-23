import React, { useId, useRef, useState } from 'react'
import { Image, Platform, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { problemProps, SelectField, spacePresses, ToggleRow, type Problem } from '../FormControls'
import { DocumentSheet } from '../DocumentSheet'
import { SaveBar, TextStep } from '../SaveBar'
import { Button } from '../agreement/ui'
import { Check } from '../ScreenGlyphs'
import { Picture } from '../Picture'
import type { CatalogInk } from './ink'
import { useLink } from './link'

/** A select whose choices open in a sheet: a radio row for each, taken with the sheet's button and left as it was by Cancel, as Airbnb's "Select one". */
export function ChoiceSheet({ field, value, disabled, problem, choose, ink }: {
  field: CatalogField & { choice_sheet: NonNullable<CatalogField['choice_sheet']> }; value: string; disabled: boolean; problem?: Problem; choose(value: string): void; ink: CatalogInk
}) {
  const [picked, setPicked] = useState<string>()
  const { title, select_label, cancel_label, close_label } = field.choice_sheet
  const close = () => setPicked(undefined)
  return <>
    <SelectField label={field.label} value={value} choices={field.choices ?? []} disabled={disabled} problem={problem} setValue={choose} ink={ink} boxed={field.boxed} required={!field.optional} openSheet={() => setPicked(value)} />
    <DocumentSheet visible={picked !== undefined} sheet={{ id: 'choice-sheet', accessibility_label: title, close_label, compact_below: 768, max_width: 532, corner_radius: 20 }}
      colors={{ background: ink.background, foreground: ink.text, scrim: ink.scrim }} busy={false} dismiss={close}
      footer={() => <View style={{ paddingHorizontal: 24 }}><SaveBar ink={ink} save={<Button ink={ink} primary label={select_label} disabled={!picked} onPress={() => { choose(picked!); close() }} />}>
        <TextStep ink={ink} label={cancel_label} onPress={close} /></SaveBar></View>}>
      {() => <View style={{ width: '100%', padding: 24, paddingTop: 20, gap: 16 }}>
        <Text accessibilityRole="header" style={{ color: ink.text, textAlign: 'center', paddingHorizontal: 36, fontSize: 16, lineHeight: 24, fontWeight: '600' as const }}>{title}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={title}>
          {field.choices?.map(choice => <Pressable key={choice.value} accessibilityRole="radio" accessibilityLabel={choice.label} aria-checked={choice.value === picked} onPress={() => setPicked(choice.value)}
            {...spacePresses(() => setPicked(choice.value))} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
            <Text style={{ flex: 1, color: ink.text, fontSize: 16, lineHeight: 24 }}>{choice.label}</Text>
            <View aria-hidden style={{ width: 24, height: 24, borderRadius: 12, borderWidth: choice.value === picked ? 7 : 1, borderColor: choice.value === picked ? ink.text : ink.field_border }} />
          </Pressable>)}
        </View>
      </View>}
    </DocumentSheet>
  </>
}

export function ChoiceCards({ field, value, disabled, problem, choose, ink, origin, go }: {
  field: CatalogField; value: string; disabled: boolean; problem?: Problem; choose(value: string): void; ink: CatalogInk; origin: string; go(to: string): void
}) {
  const link = useLink()
  const cards = useRef(new Map<number, React.ComponentRef<typeof View>>())
  const groupId = useId()
  // A card is hovered only once the pointer moves over the group: the pointer resting where the host tapped to open this editor is not a
  // hover, and its border would read as a choice where none is made.
  const [pointing, setPointing] = useState(false)
  const choices = field.choices ?? []
  const selected = Math.max(0, choices.findIndex(choice => choice.value === value))
  const tiles = field.choice_layout === 'tiles'
  const compact = field.choice_layout === 'compact'
  if (field.choice_layout === 'switch') {
    const precise = choices[1]!
    return <View style={{ padding: 16, borderRadius: 20, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card }}>
      <ToggleRow label={precise.label} hint={precise.description} value={value === precise.value} setValue={on => choose(choices[on ? 1 : 0]!.value)} disabled={disabled} last ink={ink} />
    </View>
  }
  return <View accessibilityRole="radiogroup" accessibilityLabel={field.label} aria-required={!field.optional} {...problemProps(problem, field.hint)} style={{ gap: 12 }}
    onPointerMove={pointing ? undefined : () => setPointing(true)}>
    <View style={tiles || compact ? { flexDirection: 'row', flexWrap: 'wrap', gap: 10 } : { gap: 10 }}>
      {choices.map((choice, index) => {
        const checked = value === choice.value
        // A tile that is a photo is the photo itself, filling the tile; its label is what is read aloud, not printed.
        const photo = tiles && !choice.icon && !choice.price ? choice.image : undefined
        // A choice that cannot be taken is read with its reason, in the palette's disabled colours, and skipped by the arrow keys.
        const off = disabled || Boolean(choice.disabled)
        const press = () => choose(choice.value)
        const consequence = checked && field.per_choice?.field === field.key ? field.per_choice.values[choice.value] : undefined
        const choiceLink = consequence?.link
        const features = checked || !field.selected_features_only ? choice.features : undefined
        const description = [choice.description, choice.price, ...features ?? [], consequence?.note].filter(Boolean).join(' · ')
        const priceId = choice.price ? `${groupId}-${index}-price` : undefined
        const descriptionId = choice.description ? `${groupId}-${index}-description` : undefined
        const featuresId = features?.length ? `${groupId}-${index}-features` : undefined
        const noteId = consequence?.note ? `${groupId}-${index}-note` : undefined
        const describedBy = [descriptionId, priceId, featuresId, noteId].filter(Boolean).join(' ')
        return <React.Fragment key={choice.value}><Pressable ref={view => { if (view) cards.current.set(index, view); else cards.current.delete(index) }}
          accessibilityRole="radio" accessibilityLabel={choice.label} accessibilityHint={description || undefined}
          aria-describedby={describedBy || undefined}
          aria-checked={checked} aria-disabled={off} disabled={off} onPress={press}
          {...(Platform.OS === 'web' ? { tabIndex: off || selected !== index ? -1 : 0, onKeyDown(event: Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]) {
            const key = event.nativeEvent.key
            if (key === ' ') { spacePresses(press, off).onKeyDown?.(event); return }
            const direction = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 0
            if (!direction || disabled) return
            event.preventDefault()
            let next = (index + direction + choices.length) % choices.length
            while (choices[next]!.disabled && next !== index) next = (next + direction + choices.length) % choices.length
            if (next === index) return
            choose(choices[next]!.value)
            ;(cards.current.get(next) as unknown as HTMLElement | undefined)?.focus()
          } } : {})}
          style={({ hovered, focused }: { pressed: boolean; hovered?: boolean; focused?: boolean }) => ({ flexDirection: tiles ? 'column' : 'row', alignItems: 'flex-start', gap: 12, padding: photo ? 0 : compact ? 8 : 14,
            ...(compact ? { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' } : {}),
            ...(tiles ? { flexBasis: '29%', flexGrow: 1, maxWidth: '32%', minHeight: 92 } : {}),
            ...(photo ? { aspectRatio: 1, overflow: 'hidden' as const } : {}),
            borderRadius: 12, borderWidth: 2, borderColor: checked || focused ? ink.text : problem ? ink.accent : hovered && pointing && !off ? ink.secondary : ink.border,
            backgroundColor: checked ? ink.muted : ink.background, opacity: disabled ? 0.65 : 1 })}>
          {photo ? <Image aria-hidden source={{ uri: new URL(photo, origin).href }} resizeMode="cover" style={{ width: '100%', height: '100%' }} />
            : <>{choice.icon || (choice.image && !choice.price) ? <View aria-hidden style={{ width: 28, height: 28 }}>
            {choice.image && !choice.price ? <Image source={{ uri: new URL(choice.image, origin).href }} resizeMode="contain" style={{ width: 28, height: 28 }} />
              : <Picture name={choice.icon} size={26} color={ink.text} />}
          </View> : null}
          <View style={{ flex: tiles || compact ? undefined : 1, alignSelf: tiles ? 'stretch' : undefined, gap: 3 }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <Text style={{ flexShrink: 1, color: choice.disabled ? ink.disabled : ink.text, fontSize: tiles ? 13 : choice.price ? 20 : 16, lineHeight: tiles ? 18 : 24, fontWeight: '600' as const }}>{choice.label}</Text>
              {choice.price ? <Text nativeID={priceId} style={{ color: ink.text, fontSize: 16, fontWeight: '600' as const }}>{choice.price}</Text> : null}
            </View>
            {choice.description ? <Text nativeID={descriptionId} style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{choice.description}</Text> : null}
            {features?.length || (choice.image && choice.price) ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
              <View nativeID={featuresId} style={{ flex: 1, gap: 6 }}>{features?.map(feature => <View key={feature} style={{ flexDirection: 'row', gap: 8 }}>
                {field.selected_features_only ? <Text aria-hidden style={{ color: ink.secondary }}>•</Text> : <Check size={16} color={ink.secondary} />}<Text style={{ flex: 1, color: ink.text, fontSize: 14 }}>{feature}</Text>
              </View>)}</View>
              {choice.image ? <Image aria-hidden source={{ uri: new URL(choice.image, origin).href }} resizeMode="contain" style={{ width: 72, height: 72 }} /> : null}
            </View> : null}
          </View></>}
          {!tiles && !compact && checked ? <View aria-hidden><Check size={18} color={ink.text} /></View> : null}
        </Pressable>
        {consequence?.note || choiceLink ? <View style={{ width: '100%', gap: 4 }}>
          {consequence?.note ? <Text nativeID={noteId} style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{consequence.note}</Text> : null}
          {choiceLink ? <Pressable {...link(choiceLink.to, () => go(choiceLink.to))} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{choiceLink.label}</Text>
          </Pressable> : null}
        </View> : null}
        </React.Fragment>
      })}
    </View>
  </View>
}
