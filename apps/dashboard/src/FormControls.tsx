import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type TextStyle } from 'react-native'
import { Figure, Text, TextInput } from './Typography'
import { Modal } from './Dialog'
import { useAnchor, useCaretFollow } from './KeyboardSpace'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { Plus, Search, X } from './Glyphs'
import { Picture } from './Picture'
import { Minus } from './ScreenGlyphs'
import { menuWidth } from './MenuPopover'
import { chipStyle } from './Chips'
import { SheetHeader } from './SheetHeader'
import { CloseLabel, useLink } from './catalog/link'

type Ink = DashboardPresentation['light']

/** The workspace's label for an empty date field. */
export const EmptyDateLabel = createContext<string | undefined>(undefined)
export const FieldFocus = createContext<((focused: boolean) => void) | undefined>(undefined)

/**
 * react-native-web presses a Pressable on Space only when its role is button, so a switch, checkbox, combobox or option takes Space here, as the
 * browser's own controls do, without scrolling the page. Enter is react-native-web's.
 */
export const spacePresses = (press: () => void, disabled?: boolean) => Platform.OS === 'web' ? {
  onKeyDown(event: Parameters<NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>>[0]) {
    if (disabled || event.nativeEvent.key !== ' ') return
    event.preventDefault()
    press()
  },
} : {}

/** A field's frame: Vue's 1 px ring in the field colour, rounded 8, outlined in the text colour while its list is open and in the accent colour while its value cannot be saved. */
export const fieldFrame = (ink: Ink, open = false, invalid = false) => ({ borderWidth: 1, borderRadius: 8, borderColor: open ? ink.text : invalid ? ink.accent : ink.field_border })
/** A text box in that frame: 44 high, the text at 16 on a 20 px line. */
export const inputStyle = (ink: Ink) => ({ ...fieldFrame(ink), color: ink.text, fontSize: 16, lineHeight: 20, minHeight: 44, paddingHorizontal: 12, paddingVertical: 11 })
/** Vue's focus: the frame drawn 2 px in the text colour, inside the field so nothing around it moves. */
export const focusRing = (ink: Ink) => ({ borderColor: ink.text, ...Platform.OS === 'web' && { boxShadow: `inset 0 0 0 1px ${ink.text}`, outlineStyle: 'solid' as const, outlineColor: 'transparent' } })

/** Why a field's value cannot be saved, and the id of the words under it that say so. */
export type Problem = { id: string; message: string }

/**
 * What ties a control to its problem, as Vue's `UFormField` does: `aria-invalid`, and on the web `aria-describedby` naming the words under the
 * field. iOS and Android cannot point a control at other text, so there the words are its hint, read after its name and any hint of its own.
 */
export const problemProps = (problem?: Problem, hint?: string) => ({
  'aria-invalid': Boolean(problem),
  ...Platform.OS === 'web' ? { 'aria-describedby': problem?.id } : { accessibilityHint: [hint, problem?.message].filter(Boolean).join('. ') || undefined },
})

/**
 * A text box, Vue's `UInput` and `UTextarea` at `lg`: the field frame, the focus ring while it is being typed in, and a box of several lines that
 * starts three lines high (84 px) unless it asks for more, its text starting at the top, and grows with its text so all of it is read without an
 * inner scroll. A problem is the frame in the accent colour.
 */
export function TextField({ ink, style, multiline, rows = 3, problem, prefix, suffix, display, frame: variant, onFocus, onBlur, onLayout, ...props }: React.ComponentProps<typeof TextInput> & { ink: Ink; rows?: number; problem?: Problem; frame?: 'plain'; display?: { value?: string; style: TextStyle; mark?: React.ReactNode }
  /** The unit after the value, inside the frame in the secondary colour, as Vue's trailing slot: a currency, kg or %. It is part of the field's name, so a reader hears "Per night (THB)". */
  suffix?: string; /** The currency's sign before the value, inside the frame. */ prefix?: string }) {
  const [focused, setFocused] = useState(false)
  const trackFocus = useContext(FieldFocus)
  const grow = Boolean(multiline)
  const web = Platform.OS === 'web'
  // A unit's frame is drawn around the input and the unit, so the input itself has no edge.
  const framed = Boolean(prefix || suffix)
  const formatted = !focused && display?.value
  const frame = [problem && { borderColor: ink.accent }, focused && focusRing(ink), props.editable === false && { borderColor: ink.disabled_fill, color: ink.disabled }]
  // Android lays a placeholder out on the font's own line, 24 for Poppins at 16, whatever the line height, so a single line is that high there: a lower one cuts it.
  const line = Platform.OS === 'android' && !grow && { lineHeight: 24, paddingVertical: 9 }
  const plain = variant === 'plain' && {
    borderWidth: 0, borderBottomWidth: focused || problem ? 2 : 0,
    ...(web && { boxShadow: 'none', outlineStyle: 'solid' as const, outlineWidth: 0 }),
  }
  // A caller can remove the focused underline. Adding a border the field doesn't draw grows it on every iOS layout.
  const box: TextStyle | null | undefined = grow ? StyleSheet.flatten([framed ? { borderWidth: 0 } : fieldFrame(ink), !framed && plain, style]) : undefined
  const borderHeight = (box?.borderTopWidth ?? box?.borderWidth ?? 0) + (box?.borderBottomWidth ?? box?.borderWidth ?? 0)
  const minimum = rows * 20 + 24
  // A box of several lines is as tall as its text, so all of it is read without an inner scroll, and shrinks again as text is deleted.
  // The browser's text area is measured itself before it is painted: let its height go, read the height its text needs, and keep that.
  const area = useRef<HTMLTextAreaElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = area.current
    if (!grow || !web || !node) return
    // Letting the height go shrinks what scrolls around the box for a moment, and the browser would pull each scroller's offset in to fit, so the text
    // jumps while typing near the foot of a long field: each scroller keeps its offset across the measure.
    const kept: Array<[Element, number]> = []
    for (let scroller = node.parentElement; scroller; scroller = scroller.parentElement) if (scroller.scrollTop) kept.push([scroller, scroller.scrollTop])
    node.style.height = 'auto'
    node.style.height = `${node.scrollHeight + borderHeight}px`
    for (const [scroller, top] of kept) scroller.scrollTop = top
  }, [grow, web, props.value, width, borderHeight])
  // iOS and Android report the content size with its padding (RCTUITextView's contentSize includes textContainerInset; Android's watcher adds the
  // compound padding). Android's padding holds the border as well (Fabric sets it from the layout's content insets); iOS's text view sits inside it.
  const [contentHeight, setContentHeight] = useState(0)
  const nativeHeight = grow && !web && contentHeight ? { height: Math.max(Number(box?.minHeight ?? minimum), contentHeight + (Platform.OS === 'ios' ? borderHeight : 0)) } : null
  // In the apps the field's own scroll keeps a caret above the keyboard and the foot's bar: the text up to the caret, laid out unseen in the field's
  // type and width, is as tall as the caret is low.
  const follow = useCaretFollow()
  const mirrored = grow && !web
  const [caretEnd, setCaretEnd] = useState<number>()
  const [caretBottom, setCaretBottom] = useState(0)
  useEffect(() => {
    const view = area.current as unknown as React.ComponentRef<typeof View> | null
    if (mirrored && focused && caretBottom && view) follow?.({ view, caret: { top: caretBottom - 24, bottom: caretBottom } })
  }, [mirrored, focused, caretBottom, caretEnd, follow])
  const input = <TextInput {...props} {...problemProps(problem, props.accessibilityHint)} multiline={multiline} {...grow && web && rows === 1 && { rows }} scrollEnabled={grow && Platform.OS !== 'ios' ? false : props.scrollEnabled}
    ref={node => { area.current = node as unknown as HTMLTextAreaElement | null }}
    onSelectionChange={event => { if (mirrored) setCaretEnd(event.nativeEvent.selection.end); props.onSelectionChange?.(event) }}
    onLayout={event => { setWidth(event.nativeEvent.layout.width); onLayout?.(event) }}
    onContentSizeChange={event => { if (grow && !web) setContentHeight(event.nativeEvent.contentSize.height); props.onContentSizeChange?.(event) }} placeholderTextColor={props.placeholderTextColor ?? ink.secondary}
    onFocus={event => { setFocused(true); trackFocus?.(true); onFocus?.(event) }} onBlur={event => { setFocused(false); if (mirrored) follow?.(null); trackFocus?.(false); onBlur?.(event) }}
    style={framed ? [inputStyle(ink), { flex: 1, minWidth: 0, borderWidth: 0, paddingRight: 0, minHeight: 42, ...prefix && { paddingLeft: 0 } }, line, grow && { minHeight: minimum, textAlignVertical: 'top', overflow: 'hidden' }, web && { outlineColor: 'transparent' }, props.editable === false && { color: ink.disabled }, style, nativeHeight]
      : [inputStyle(ink), line, grow && { minHeight: minimum, textAlignVertical: 'top', overflow: 'hidden' }, ...frame, plain, style, nativeHeight, formatted && { color: 'transparent' }]} />
  const field = framed ? <View style={[{ flexDirection: 'row', alignItems: grow ? 'flex-start' : 'center', gap: 8, paddingRight: 12, ...prefix && { paddingLeft: 12 } }, fieldFrame(ink), ...frame]}>
    {prefix ? <Text aria-hidden style={{ color: props.editable === false ? ink.disabled : ink.text, fontSize: 16, lineHeight: 20 }}>{prefix}</Text> : null}
    {input}{suffix ? <Text style={{ color: props.editable === false ? ink.disabled : ink.secondary, fontSize: 14, lineHeight: 20, ...grow && { paddingTop: 11 } }}>{suffix}</Text> : null}</View>
    : display ? <View style={{ flexShrink: 1, maxWidth: '100%' }}>
      {input}
      {/* The value at rest, and beside it the mark that says it can be changed, as Airbnb's pencil by its price: a tap on either reaches the field under them. */}
      {formatted ? <View aria-hidden pointerEvents="none" style={[StyleSheet.absoluteFill, { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 }]}>
        <Figure minimumScale={0.66} style={[display.style, { flexShrink: 1, color: props.editable === false ? ink.disabled : ink.text, textAlign: 'center' }]}>{formatted}</Figure>
        {props.editable === false ? null : display.mark}
      </View> : null}
    </View> : input
  if (!mirrored) return field
  const typed = StyleSheet.flatten([inputStyle(ink), style])
  return <View>
    <Text aria-hidden importantForAccessibility="no-hide-descendants" onLayout={event => setCaretBottom(event.nativeEvent.layout.height)}
      style={[typed, { position: 'absolute', left: 0, right: 0, height: undefined, minHeight: 0, opacity: 0, pointerEvents: 'none' }]}>{String(props.value ?? '').slice(0, caretEnd) + '\u200b'}</Text>
    {field}
  </View>
}

/** What a field says under it when its value cannot be saved, in the accent colour, under the id its control names: Vue's `UFormField` error. */
/** A section's heading over its rows, Vue's `h2` `text-lg font-semibold text-highlighted`: Poppins 600 at 18/28 in the text colour. */
export function SectionHeading({ label, ink, style }: { label: string; ink: Ink; style?: React.ComponentProps<typeof Text>['style'] }) {
  return <Text accessibilityRole="header" aria-level={2} style={[{ color: ink.text, fontSize: 18, lineHeight: 28, fontWeight: '600' as const }, style]}>{label}</Text>
}

export function FieldError({ problem, ink }: { problem?: Problem; ink: Ink }) {
  return problem ? <Text nativeID={problem.id} style={{ color: ink.accent, fontSize: 14, lineHeight: 20 }}>{problem.message}</Text> : null
}

/**
 * A number between its bounds as Airbnb's counters: round minus and plus either side of the count, a step of one, and the count can also be typed. A blank number
 * stays blank until a step is pressed. Its field's label stands to its left on the same line.
 */
export function NumberStepper({ label, value, setValue, min, max, excluded, optional, placeholder, disabled, problem, ink, stepSize = 1, figure, unit, display, onBlur, parseNumber }: {
  label: string; value: string; setValue(next: string): void; min?: number; max?: number; excluded?: number[]; optional?: boolean; placeholder?: string; disabled?: boolean; problem?: Problem; ink: Ink
  stepSize?: number; figure?: React.ComponentProps<typeof TextInput>['style']; unit?: React.ReactNode; display?: { value?: string; style: TextStyle }; onBlur?(): void;
  parseNumber?(value: string): number | null
}) {
  const number = !value.trim() ? null : parseNumber ? parseNumber(value) : Number(value)
  const known = number !== null && Number.isFinite(number)
  const atMinimum = known && min !== undefined && number <= min
  const step = (by: number) => {
    if (by < 0 && atMinimum && optional) { setValue(''); return }
    // A blank count steps from nothing: one step each way, never to a bound.
    let next = (known ? number : 0) + by * stepSize
    while (excluded?.includes(next)) next += by * stepSize
    setValue(String(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next))))
  }
  const button = (by: number, off: boolean) => <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${by > 0 ? '+' : '−'}`} disabled={disabled || off} onPress={() => step(by)}
    style={{ width: figure ? 44 : 32, height: figure ? 44 : 32, flexShrink: 0, borderRadius: figure ? 22 : 16, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center' }}>
    {by > 0 ? <Plus size={16} color={disabled || off ? ink.disabled : ink.text} /> : <Minus size={16} color={disabled || off ? ink.disabled : ink.text} />}</Pressable>
  // A figure stepper takes its container's width and its number gives way, so both circles stay whole on a phone.
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, ...(figure ? { alignSelf: 'stretch' as const, justifyContent: 'center' as const, maxWidth: '100%' as const } : {}) }}>
    {button(-1, known ? atMinimum && !optional : (min ?? 0) >= 0)}
    <TextField ink={ink} frame="plain" accessibilityLabel={label} role="spinbutton" inputMode="decimal" editable={!disabled} value={value} placeholder={placeholder} onChangeText={setValue}
      onBlur={onBlur} problem={problem} display={display} aria-valuetext={display?.value} accessibilityValue={display?.value ? { text: display.value } : undefined}
      style={[{ width: figure ? display || placeholder ? 208 : 132 : placeholder && placeholder.length > 3 ? 128 : 64, flexShrink: figure ? 1 : 0, minWidth: figure ? 0 : undefined,
        // A figure's field is one figure high whether blank or typed: iOS keeps the blank one's height as the type grows, cutting the figure.
        minHeight: figure ? StyleSheet.flatten(figure)?.lineHeight : 32, padding: 0, paddingHorizontal: 0, paddingVertical: 0,
        textAlign: 'center', fontSize: 16, color: disabled ? ink.disabled : ink.text, borderRadius: 8 }, figure, figure && !value && placeholder ? { fontSize: 18, lineHeight: 26 } : null]} />
    {unit}
    {button(1, known && max !== undefined && number >= max)}
  </View>
}

/**
 * A panel that floats over the form from the field it belongs to: below it, or above it where there is no room below, never moving the fields
 * around it. A press outside it, Escape or the device's back closes it.
 */
export function Popover({ anchor, open, close, width, ink, children }: {
  anchor: React.RefObject<React.ComponentRef<typeof View> | null>; open: boolean; close(): void; width?: number; ink: Ink; children: React.ReactNode
}) {
  const screen = useWindowDimensions()
  const at = useAnchor(anchor, open)
  const [drawn, setDrawn] = useState({ width: 0, height: 0 })
  const height = drawn.height
  // The space it floats in: the window, less the keyboard in the apps.
  const [measured, setMeasured] = useState<number>()
  const room = measured ?? screen.height
  useLayoutEffect(() => {
    if (!open) setDrawn({ width: 0, height: 0 })
  }, [open])
  // Closed, the modal stays mounted so iOS reports its dismissal (Dialog.tsx).
  if (!open || !at) return <Modal transparent visible={false} animationType="none" onRequestClose={close} />
  // A set width is kept; otherwise the list is at least as wide as its field and grows to fit its labels up to the menu width, and is
  // measured at the screen's margin before it is placed under the field, so the space right of the field does not wrap its labels.
  const least = Math.min(at.width, screen.width - 16)
  const size = width === undefined ? { minWidth: least, maxWidth: Math.max(least, menuWidth(screen.width)) } : { width: Math.min(width, screen.width - 16) }
  const panel = width === undefined ? drawn.width : size.width!
  const left = panel ? Math.max(8, Math.min(at.x, screen.width - panel - 8)) : 8
  const below = at.y + at.height + 8
  // Below the field where it fits, else above it, else as low as the screen lets it sit, over the field.
  const top = !height || below + height <= room - 8 ? below : at.y - 8 - height >= 8 && at.y <= room ? at.y - 8 - height : Math.max(8, room - 8 - height)
  return <Modal transparent visible animationType="none" onRequestClose={close}>
    <Pressable accessible={false} onLayout={Platform.OS === 'web' ? undefined : event => setMeasured(event.nativeEvent.layout.height)} onPress={close} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
    <View onLayout={event => { const { width: w, height: h } = event.nativeEvent.layout; setDrawn(last => last.width === w && last.height === h ? last : { width: w, height: h }) }}
      style={{ position: 'absolute', top, left, ...size, maxHeight: room - 16, opacity: height ? 1 : 0,
      padding: 16, borderRadius: 16, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card,
      shadowColor: ink.shadow, shadowOpacity: 0.12, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 8 }}>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 8 }}>{children}</ScrollView>
    </View>
  </Modal>
}

/** A field whose name is inside its frame, as Airbnb's: 60 high, the name at the value's size while the field is empty and small above the value once it has one. The two halves of a pair share the edge between them. */
export type Boxed = 'alone' | 'start' | 'end'
const boxFrame = (boxed: Boxed) => ({ minHeight: 60, paddingHorizontal: 16, borderRadius: 12,
  ...boxed === 'start' && { borderTopRightRadius: 0, borderBottomRightRadius: 0 }, ...boxed === 'end' && { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 } })
const boxName = { fontSize: 12, lineHeight: 16 }

/** A text box of that kind. */
export function BoxedTextField({ label, boxed, ...props }: Omit<React.ComponentProps<typeof TextField>, 'style' | 'suffix' | 'display' | 'frame'> & { label: string; boxed: Boxed }) {
  const [focused, setFocused] = useState(false)
  const raised = focused || Boolean(props.value)
  return <View>
    <TextField {...props} accessibilityLabel={label} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ ...boxFrame(boxed), paddingTop: raised ? 27 : 19, paddingBottom: raised ? 11 : 19 }} />
    <Text aria-hidden numberOfLines={1} pointerEvents="none" style={{ position: 'absolute', left: 17, right: 17, top: raised ? 11 : 20, color: props.editable === false ? props.ink.disabled : props.ink.secondary, ...raised ? boxName : { fontSize: 16, lineHeight: 20 } }}>{label}</Text>
  </View>
}

/** One choice from a list that opens below the field: the chosen one shown in the field, a check beside it in the list. */
export function SelectField({ label, value, choices, setValue, placeholder, disabled, problem, icon: Icon, pill, searchLabel, listWidth, ink, frame, boxed, required }: {
  label: string; value: string; choices: Array<{ value: string; label: string; description?: string; icon?: string }>; setValue(next: string): void; placeholder?: string; disabled?: boolean; problem?: Problem
  /** The list's width where the field is narrower than its choices read: a country's name beside its calling code. */
  listWidth?: number
  frame?: 'plain'
  /** A boxed field that must be chosen is marked while it is empty, as `FieldLabel` marks one. */
  boxed?: Boxed; required?: boolean
  /** A long list opens with a search box of this name above it, as Vue's `USelectMenu` does; the list keeps the choices whose label holds the words. */
  searchLabel?: string
  /** A picture before the value: a pin for a place. */
  icon?: React.ComponentType<{ size?: number; color?: string }>
  /** The shared filter chip with a chevron, as a filter above a list is. */
  pill?: boolean; ink: Ink
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const anchor = useRef<React.ComponentRef<typeof View>>(null)
  const chosen = choices.find(choice => choice.value === value && (choice.value || !boxed))
  const words = query.trim().toLowerCase()
  const shown = words ? choices.filter(choice => choice.label.toLowerCase().includes(words)) : choices
  const close = () => { setOpen(false); setQuery('') }
  return <View ref={anchor}>
    <Pressable accessibilityRole="combobox" accessibilityLabel={label} accessibilityValue={{ text: chosen?.label ?? '' }} {...problemProps(problem)} accessibilityState={{ disabled: Boolean(disabled), expanded: open }}
      disabled={disabled} onPress={() => open ? close() : setOpen(true)} {...spacePresses(() => open ? close() : setOpen(true), disabled)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: frame ? 36 : 44, paddingHorizontal: 12, ...fieldFrame(ink, open, Boolean(problem)),
        ...frame && { borderWidth: 0, paddingHorizontal: 0 }, ...boxed && { ...boxFrame(boxed), paddingVertical: 9 }, ...pill && { ...chipStyle(ink, false).box, borderWidth: 0, gap: 8 }, ...disabled && { borderColor: ink.disabled_fill } }}>
      {Icon ? <Icon size={20} color={disabled ? ink.disabled : ink.text} /> : chosen?.icon ? <Picture name={chosen.icon} required size={20} color={ink.text} /> : null}
      {boxed ? <View style={{ flex: 1, gap: 1 }}>
        {chosen ? <Text style={{ ...boxName, color: disabled ? ink.disabled : ink.secondary }}>{label}</Text> : null}
        <Text style={{ fontSize: 16, lineHeight: 20, color: disabled ? ink.disabled : chosen ? ink.text : ink.secondary }}>{chosen?.label ?? label}{chosen || !required ? null : <Text style={{ color: ink.accent }}>&#8201;*</Text>}</Text>
      </View>
        : <Text numberOfLines={pill ? undefined : 1} style={{ flexShrink: 1, flexGrow: pill ? 0 : 1, fontSize: 16, ...pill && chipStyle(ink, false).label, color: disabled ? ink.disabled : chosen ? ink.text : ink.secondary }}>{chosen?.label ?? placeholder ?? ''}</Text>}
      <Picture name="i-lucide-chevron-down" required size={pill ? 16 : 20} color={ink.text} />
    </Pressable>
    <Popover anchor={anchor} open={open && !disabled} close={close} width={listWidth} ink={ink}>
      {searchLabel ? <SearchField label={searchLabel} value={query} setValue={setQuery} autoFocus ink={ink} /> : null}
      <ScrollView role={"listbox" as "list"} accessibilityLabel={label} style={{ maxHeight: 288 }} keyboardShouldPersistTaps="handled">
        {shown.map(choice => <Pressable key={choice.value} role="option" accessibilityLabel={choice.label} aria-selected={choice.value === value}
          onPress={() => { setValue(choice.value); close() }} {...spacePresses(() => { setValue(choice.value); close() })} style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: hovered ? ink.muted : undefined })}>
          {choice.icon ? <Picture name={choice.icon} required size={20} color={ink.text} /> : null}
          {/* Grown from its labels' own width, so a list sized by its labels reads each on one line where it fits. */}
          <View style={{ flexGrow: 1, flexShrink: 1 }}>
            <Text style={{ color: ink.text, fontSize: 16 }}>{choice.label}</Text>
            {choice.description ? <Text style={{ color: ink.secondary, fontSize: 14 }}>{choice.description}</Text> : null}
          </View>
          {choice.value === value ? <Picture name="i-lucide-check" required size={18} color={ink.text} /> : null}
        </Pressable>)}
      </ScrollView>
    </Popover>
  </View>
}

/** A search box: the field's frame with a magnifier before the text, which starts 40 px in, as Vue's did. */
export function SearchField({ label, placeholder = label, value, setValue, submit, ink, autoFocus, maxLength, close, disabled }: {
  label: string; placeholder?: string; value: string; setValue(next: string): void; /** For a search the server answers: Return sends it. */ submit?(): void; ink: Ink; autoFocus?: boolean; maxLength?: number; disabled?: boolean; close?: { label: string; action(): void }
}) {
  const [focused, setFocused] = useState(false)
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingLeft: 11, paddingRight: close ? 4 : 12, ...fieldFrame(ink), ...focused && focusRing(ink) }}>
    <Search size={20} color={ink.secondary} />
    <TextInput accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={ink.secondary} inputMode="search" returnKeyType="search" autoCapitalize="none"
      autoFocus={autoFocus} editable={!disabled} maxLength={maxLength} value={value} onChangeText={setValue} onSubmitEditing={submit} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ flex: 1, minWidth: 0, color: ink.text, fontSize: 16, ...Platform.OS === 'ios' ? { minHeight: 42, paddingVertical: 0 } : { paddingVertical: 9 }, backgroundColor: 'transparent', ...Platform.OS === 'web' && { outlineStyle: 'solid', outlineColor: 'transparent' } }} />
    {close ? <Pressable accessibilityRole="button" accessibilityLabel={close.label} onPress={close.action}
      style={({ hovered }: { hovered?: boolean }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: hovered ? ink.muted : undefined })}>
      <X size={18} color={ink.text} /></Pressable> : null}
  </View>
}

/**
 * A yes/no switch, Vue's `USwitch` at `lg`: a 40 × 22 track, filled in the text colour when on and in the field edge when off, and an 18 px thumb in
 * the page colour that slides 18 px; with a problem the track is edged in the accent colour, Vue's error colour. Keyboard focus draws a solid 2 px ring in the text colour 2 px out, not Nuxt UI's quarter-strength one, which falls under 3:1 contrast; disabled is three-quarters strength.
 */
export function Toggle({ label, value, setValue, disabled, problem, ink, testID }: { label: string; value: boolean; setValue(next: boolean): void; disabled?: boolean; problem?: Problem; ink: Ink; testID?: string }) {
  const [focused, setFocused] = useState(false)
  const trackFocus = useContext(FieldFocus)
  return <Pressable testID={testID} role="switch" accessibilityLabel={label} aria-checked={value} {...problemProps(problem)} accessibilityState={{ checked: value, disabled: Boolean(disabled) }} disabled={disabled}
    onPress={() => setValue(!value)} onFocus={() => { setFocused(true); trackFocus?.(true) }} onBlur={() => { setFocused(false); trackFocus?.(false) }} hitSlop={11}
    {...spacePresses(() => setValue(!value), disabled)}
    style={{ width: 40, height: 22, flexShrink: 0, borderRadius: 11,
      ...focused && Platform.OS === 'web' && { outlineStyle: 'solid', outlineWidth: 2, outlineOffset: 2, outlineColor: ink.text } }}>
    <View testID="switch-track" pointerEvents="none" style={{ width: 40, height: 22, borderRadius: 11, justifyContent: 'center', paddingHorizontal: 2,
      alignItems: value ? 'flex-end' : 'flex-start', backgroundColor: disabled ? ink.disabled : value ? ink.text : ink.field_border,
      ...problem && { borderWidth: 1, borderColor: ink.accent, paddingHorizontal: 1 } }}>
      <View testID="switch-thumb" style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: ink.background,
        shadowColor: ink.shadow, shadowOpacity: 0.1, shadowRadius: 6, shadowOffset: { width: 0, height: 4 }, elevation: 2 }} />
    </View>
  </Pressable>
}

/**
 * One setting answered by a switch on the right, Vue's `SettingRow`: the 16 px label and a 14 px line under it, 24 px above and below, and a rule
 * between rows but not after the last. Pressing the label flips the switch too.
 */
export function ToggleRow({ label, hint, value, setValue, disabled, last, problem, ink, testID, compact }: {
  label: string; hint?: string; value: boolean; setValue(next: boolean): void; disabled?: boolean; last?: boolean; problem?: Problem; ink: Ink; testID?: string; compact?: boolean
}) {
  return <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 16, paddingVertical: compact ? 10 : 24, ...!last && { borderBottomWidth: 1, borderBottomColor: ink.border } }}>
    <Pressable accessible={false} disabled={disabled} onPress={() => setValue(!value)} style={{ flex: 1, minWidth: 0 }}>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24 }}>{label}</Text>
      {hint ? <Text style={{ marginTop: 4, color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{hint}</Text> : null}
      {problem ? <View style={{ marginTop: 4 }}><FieldError problem={problem} ink={ink} /></View> : null}
    </Pressable>
    <View style={{ marginTop: 1 }}><Toggle testID={testID} label={label} value={value} setValue={setValue} disabled={disabled} problem={problem} ink={ink} /></View>
  </View>
}

/**
 * One choice of several, Vue's `UCheckbox` at `lg`: an 18 px box with the field corner, its edge in the field colour, filled in the text colour with a
 * check when chosen; a 16 px medium label 10 px after it and a 14 px line under the label. The whole row is the target. A problem edges the box in the accent colour.
 */
export function Checkbox({ label, description, checked, setChecked, disabled, problem, ink }: {
  label: string; description?: string; checked: boolean; setChecked(next: boolean): void; disabled?: boolean; problem?: Problem; ink: Ink
}) {
  const [focused, setFocused] = useState(false)
  return <Pressable role="checkbox" aria-checked={checked} accessibilityLabel={label} accessibilityHint={description} {...problemProps(problem, description)} accessibilityState={{ checked, disabled: Boolean(disabled) }}
    disabled={disabled} onPress={() => setChecked(!checked)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    {...spacePresses(() => setChecked(!checked), disabled)}
    style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 44, paddingVertical: 10 }}>
    <View style={{ width: 18, height: 18, marginTop: 3, borderRadius: 4, borderWidth: checked ? 0 : 1, borderColor: problem ? ink.accent : disabled ? ink.disabled : ink.field_border, backgroundColor: checked ? disabled ? ink.disabled : ink.text : ink.background,
      alignItems: 'center', justifyContent: 'center', ...focused && Platform.OS === 'web' && { outlineStyle: 'solid', outlineWidth: 2, outlineOffset: 2, outlineColor: ink.text } }}>
      {checked ? <Picture name="i-lucide-check" required size={14} color={ink.background} /> : null}
    </View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{label}</Text>
      {description ? <Text style={{ color: disabled ? ink.disabled : ink.secondary, fontSize: 14, lineHeight: 20 }}>{description}</Text> : null}
    </View>
  </Pressable>
}

/** An icon-only action, Vue's ghost `UButton` at `lg`: a 40 px square, rounded 8, its 20 px icon in the text colour, shaded on hover; named for readers. */
export function IconButton({ icon: Icon, label, onPress, disabled, expanded, soft, ink, testID }: {
  icon: React.ComponentType<{ size?: number; color?: string }>; label: string; onPress(): void; disabled?: boolean; expanded?: boolean
  /** Vue's soft `UButton` at `md`, laid over a photo: 32 px, rounded 6, always filled in the muted colour. */
  soft?: boolean; ink: Ink; testID?: string
}) {
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} aria-expanded={expanded} disabled={disabled} onPress={onPress} hitSlop={soft ? 6 : 2}
    style={({ hovered }: { hovered?: boolean }) => ({ width: soft ? 32 : 40, height: soft ? 32 : 40, borderRadius: soft ? 6 : 8, alignItems: 'center', justifyContent: 'center',
      backgroundColor: soft || hovered && !disabled ? ink.muted : undefined })}>
    <Icon size={20} color={disabled ? ink.disabled : ink.text} />
  </Pressable>
}

/** A secondary action, Vue's outline `UButton` at `lg`: 40 px high, rounded 8, a 1 px edge in the field colour, an optional 20 px icon before 16 px text. */
export function OutlineButton({ icon: Icon, label, onPress, disabled, ink, testID, pill }: {
  icon?: React.ComponentType<{ size?: number; color?: string }>; label: string; onPress(): void; disabled?: boolean; ink: Ink; testID?: string; pill?: boolean
}) {
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={onPress} hitSlop={2}
    style={({ hovered }: { hovered?: boolean }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingVertical: 9, paddingHorizontal: pill ? 16 : 12,
      borderRadius: pill ? 999 : 8, borderWidth: 1, borderColor: disabled ? ink.disabled_fill : pill ? ink.border : ink.field_border, backgroundColor: hovered && !disabled ? ink.muted : undefined })}>
    {Icon ? <Icon size={20} color={disabled ? ink.disabled : ink.text} /> : null}
    <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 20, fontWeight: '500' as const }}>{label}</Text>
  </Pressable>
}

/** A field's label: a red mark when it must be filled, and its hint at the end of the line, wrapping below when long. */
export function FieldLabel({ label, required, hint, link, ink }: { label: string; required: boolean; hint?: string; ink: Ink
  /** Opposite the label, the screen its choices are managed on. */
  link?: { label: string; to: string; open(): void } }) {
  const anchor = useLink()
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, rowGap: 2 }}>
    <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '500' as const }}>{label}{required ? <Text style={{ color: ink.accent }}>&#8201;*</Text> : null}</Text>
    {hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{hint}</Text> : null}
    {link ? <Pressable {...anchor(link.to, link.open)} hitSlop={8}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, textDecorationLine: 'underline' }}>{link.label}</Text></Pressable> : null}
  </View>
}

/**
 * The full-screen dialog: a page sheet on an iPhone. An iPad floats a page sheet as a card and does not say where, which its foot must know to
 * stand on the keyboard, so there it fills the window, where it has no swipe: the header every sheet has holds its Close. The sheet keeps its
 * content clear of the status and navigation bars itself.
 */
export function PageSheet({ visible = true, title, headingInContent, ink, busy, close, actions, children }: {
  visible?: boolean; title?: string; ink: Ink
  /** The content opens with the title as its heading, so the header does not repeat it. */
  headingInContent?: boolean
  /** Something is being sent: the sheet cannot be closed until it is answered. */
  busy?: boolean
  close: () => void
  /** What the header holds opposite Close. */
  actions?: React.ReactNode
  children: React.ReactNode | (() => React.ReactNode)
}) {
  const closeLabel = useContext(CloseLabel)
  return <Modal visible={visible} accessibilityLabel={title} animationType="slide" presentationStyle={Platform.OS === 'ios' && Platform.isPad ? 'fullScreen' : 'pageSheet'} onRequestClose={() => { if (!busy) close() }}>
    {() => <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1, backgroundColor: ink.background }}>
      <SheetHeader ink={ink} title={headingInContent ? '' : title ?? ''} closeLabel={closeLabel!} onClose={close} disabled={busy} actions={actions} />
      {typeof children === 'function' ? children() : children}
    </SafeAreaView>}
  </Modal>
}

/** The editor's insertion labels, highlighted wherever a template is shown. */
export function InsertionText({ text, insertions, ink }: { text: string; insertions: readonly { value: string; label: string }[]; ink: Ink }) {
  const parts: React.ReactNode[] = []
  let offset = 0
  while (offset < text.length) {
    const next = insertions.map(item => ({ ...item, at: text.indexOf(item.value, offset) })).filter(item => item.at >= 0).sort((a, b) => a.at - b.at)[0]
    if (!next) { parts.push(text.slice(offset)); break }
    parts.push(text.slice(offset, next.at))
    parts.push(<Text key={next.at} style={{ backgroundColor: ink.today_fill, color: ink.text, borderRadius: 4, fontWeight: '500' }}>{next.label}</Text>)
    offset = next.at + next.value.length
  }
  return <>{parts}</>
}
