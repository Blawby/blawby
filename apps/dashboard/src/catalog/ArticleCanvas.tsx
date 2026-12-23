import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Platform, Pressable, View, type TextStyle, type ViewStyle } from 'react-native'
import { Text } from '../Typography'
import { Picture } from '../Picture'
import { DateTimeField, dateKind } from '../DateTimeField'
import { IconButton, OutlineButton, TextField, type Problem } from '../FormControls'
import { Plus, X } from '../Glyphs'
import { addCoverBlock, addTextAfter, blockText, insertBlock, isEmptyText, isTextBlock, markdownData, moveBlock, parseArticleBlocks, removeBlock, splitBlock, type ArticleBlock, type ArticleInsert } from '../../../../shared/article-blocks'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { errorFromTelemetry } from '../../../../shared/error-telemetry'
import { mediaStillUrl } from '../../../../shared/media-placement-contract'
import { videoClock, videoUploadDate, youTubeThumbnailUrl, youTubeVideoId } from '../../../../shared/youtube-video'
import type { DashboardHost } from '../host'
import { EditorBoundary } from './EditorBoundary'
import { alpha, type CatalogInk } from './ink'
import { LibraryButton, VideoMark } from './MediaLibrary'

const RichText = lazy(() => import('./RichText'))

const web = Platform.OS === 'web'
const keyOf = (block: ArticleBlock) => block.key ?? block.id!
/** A press that leaves the keyboard where it is: Safari would otherwise move it off the block the button belongs to, and the button with it. */
const keepsFocus = web ? { onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() } as object : {}

/** The article's sheet in the site's own colours; Blawby's own articles are drawn in the dashboard's. */
function sheetInk(ink: CatalogInk, colors: NonNullable<CatalogField['article_blocks']>['colors']): CatalogInk {
  if (!colors) return ink
  const line = alpha(colors.text, 0.25)
  return { ...ink, background: colors.ground, card: colors.surface, muted: colors.surface, text: colors.text, secondary: colors.muted, border: line, field_border: line, disabled_fill: line }
}

/** A round button beside a block: the picture is its only face, so its name is read to a screen reader. */
function RoundButton({ label, icon, open, ink, onPress }: { label: string; icon: string; open?: boolean; ink: CatalogInk; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open} onPress={onPress} hitSlop={6} {...keepsFocus}
    style={{ width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center', ...open && { transform: [{ rotate: '45deg' }] } }}>
    <Picture name={icon} size={16} color={ink.secondary} /></Pressable>
}

/** An article written where it is read: its title, its excerpt, its cover and its blocks on one sheet, each edited in place. */
export default function ArticleCanvas({ field, value, title, change, host, disabled, source, problem, refused, ink: page, failed }: {
  field: CatalogField & { article_blocks: NonNullable<CatalogField['article_blocks']>; upload: NonNullable<CatalogField['upload']> }
  value: string; title: { value: string; change(next: string): void; problem?: Problem }; change(next: string): void; host: DashboardHost; disabled: boolean
  /** The blocks edited as their Markdown source, by key: what the rich editor cannot keep. */
  source: { keys: ReadonlySet<string>; add(key: string): void }
  problem?: Problem
  /** The block a save was refused for, as it was sent, and why. */
  refused?: { key: string; sent: string; message: string }
  ink: CatalogInk; failed(cause: unknown): void
}) {
  const canvas = field.article_blocks
  const { labels } = canvas
  const ink = sheetInk(page, canvas.colors)
  const blocks = parseArticleBlocks(value)
  // The blocks as last changed, so two changes in one turn (a word typed as a block is moved) both land.
  const latest = useRef(blocks)
  useLayoutEffect(() => { latest.current = parseArticleBlocks(value) }, [value])
  const [focused, setFocused] = useState<string>()
  const [inserting, setInserting] = useState<string>()
  const [width, setWidth] = useState(0)
  const sections = useRef(new Map<string, React.ComponentRef<typeof View>>())
  // The block that takes the keyboard once it is drawn: one that moved, or the one beside a block that was added to or removed.
  const wanted = useRef<string>(undefined)
  useEffect(() => {
    const key = wanted.current
    if (!key || !web) return
    const section = sections.current.get(key) as unknown as HTMLElement | undefined
    const caret = section?.querySelector<HTMLElement>('[contenteditable="true"], textarea, input') ?? section
    if (!caret) return
    wanted.current = undefined
    caret.focus()
    if (caret instanceof HTMLTextAreaElement) caret.setSelectionRange(caret.value.length, caret.value.length)
  })

  useEffect(() => { if (web && refused) (sections.current.get(refused.key) as unknown as HTMLElement | undefined)?.scrollIntoView({ block: 'center' }) }, [refused])

  const at = (key: string) => latest.current.findIndex(block => keyOf(block) === key)
  const apply = (next: ArticleBlock[]) => { latest.current = next; change(JSON.stringify(next)) }
  const update = (key: string, edit: (block: ArticleBlock) => ArticleBlock) => apply(latest.current.map(block => keyOf(block) === key ? edit(block) : block))
  const setData = (key: string, data: Record<string, unknown>) => update(key, block => ({ ...block, data: { ...block.data, ...data } }))
  function write(key: string, markdown: string) {
    const data = markdownData(markdown)
    // The block turns into its source field, and the writer goes on typing in it.
    if (data.editor_mode === 'source') wanted.current = key
    setData(key, data)
  }
  function move(key: string, direction: -1 | 1) {
    wanted.current = key
    apply(moveBlock(latest.current, at(key), direction))
  }
  function remove(key: string, direction: 'back' | 'forward') {
    const index = at(key)
    if (isTextBlock(latest.current[index]) && !latest.current[index + (direction === 'back' ? -1 : 1)]) return
    const next = removeBlock(latest.current, index)
    const beside = next[direction === 'back' ? Math.max(0, index - 1) : Math.min(index, next.length - 1)]
    wanted.current = beside && keyOf(beside)
    apply(next)
  }
  function insert(key: string, type: ArticleInsert) {
    const index = at(key), empty = isEmptyText(latest.current[index])
    const next = insertBlock(latest.current, index, type)
    wanted.current = keyOf(next[empty ? index : index + 1]!)
    setInserting(undefined)
    apply(next)
  }
  function split(key: string, type: ArticleInsert, before: string, after: string) {
    const index = at(key)
    const next = splitBlock(latest.current, index, type, before, after)
    wanted.current = keyOf(next[index + 1]!)
    apply(next)
  }

  const box = { gap: 8, borderWidth: 1, borderStyle: 'dashed' as const, borderColor: ink.border, borderRadius: 12, padding: 16 }
  const muted: TextStyle = { color: ink.secondary, fontSize: 14, lineHeight: 20 }
  const text = (key: string, name: string, block: ArticleBlock, label: string, options: { rows?: number; placeholder?: string; url?: boolean } = {}) => <TextField ink={ink} accessibilityLabel={label}
    placeholder={options.placeholder ?? label} value={String(block.data[name] ?? '')} editable={!disabled} multiline={Boolean(options.rows)} rows={options.rows}
    inputMode={options.url ? 'url' : undefined} autoCapitalize={options.url ? 'none' : undefined} onChangeText={next => setData(key, { [name]: next || null })} />

  const library = (pick: React.ComponentProps<typeof LibraryButton>['pick']) => <LibraryButton host={host} uploadPath={field.upload.path} accept="image" disabled={disabled} ink={page} pick={pick}
    upload={{ ...field.upload, label: field.upload.choose_label, unavailable: field.upload.unavailable_label!, failed: field.upload.unverified_label!, notReady: labels.photo_not_ready }} />

  function content(block: ArticleBlock, index: number) {
    const key = keyOf(block)
    if (block.type === 'markdown') {
      const written = blockText(block)
      if (block.data.editor_mode === 'source' || source.keys.has(key)) return <TextField ink={ink} accessibilityLabel={field.label} placeholder={canvas.placeholder} value={written} editable={!disabled} multiline rows={3} frame="plain"
        onChangeText={next => setData(key, markdownData(next, 'source'))} style={{ paddingHorizontal: 0, borderBottomWidth: 0, fontSize: 16, lineHeight: 28 }} />
      return <EditorBoundary failed={failed}><Suspense fallback={<ActivityIndicator color={ink.text} style={{ minHeight: 28 }} />}>
        <RichText label={field.label} canvas menus={web} invalid={false} required={false} value={written} placeholder={canvas.placeholder} editable={!disabled} labels={canvas.rich_text}
          ink={{ text: ink.text, secondary: ink.secondary, border: ink.border, accent: canvas.colors?.action ?? ink.accent, muted: ink.muted, card: ink.card }}
          inserts={canvas.inserts.flatMap(({ value: type, label }) => type === 'image' || type === 'faq' || type === 'how_to' || type === 'subscribe' ? [{ value: type, label }] : [])}
          onChange={async next => write(key, next)} onSplit={async (type, before, after) => split(key, type, before, after)}
          onBlockKey={async pressed => { if (pressed === 'up' || pressed === 'down') move(key, pressed === 'up' ? -1 : 1); else remove(key, pressed) }}
          onFocusChange={async active => { if (active) setFocused(key) }}
          onSource={async () => source.add(key)} onFailure={async cause => failed(errorFromTelemetry(cause))} dom={{ matchContents: true, scrollEnabled: false }} />
      </Suspense></EditorBoundary>
    }
    if (block.type === 'heading') return <TextField ink={ink} accessibilityLabel={canvas.block_labels.heading} value={blockText(block)} editable={!disabled} multiline rows={1} frame="plain" submitBehavior="submit"
      onSubmitEditing={() => { const next = addTextAfter(latest.current, at(key)); wanted.current = keyOf(next[at(key) + 1]!); apply(next) }}
      onKeyPress={event => {
        const { key: pressed, metaKey, ctrlKey, shiftKey, altKey } = event.nativeEvent as unknown as KeyboardEvent
        if ((metaKey || ctrlKey) && shiftKey) { if (pressed !== 'ArrowUp' && pressed !== 'ArrowDown') return; event.preventDefault(); move(key, pressed === 'ArrowUp' ? -1 : 1) }
        else if (!metaKey && !ctrlKey && !altKey && isEmptyText(block) && (pressed === 'Backspace' || pressed === 'Delete')) { event.preventDefault(); remove(key, pressed === 'Backspace' ? 'back' : 'forward') }
      }}
      onChangeText={next => setData(key, { text: next.replace(/[\r\n]+/g, ' ') })} style={{ paddingHorizontal: 0, paddingVertical: 4, minHeight: 40, borderBottomWidth: 0, fontSize: 24, lineHeight: 32, fontWeight: '600' }} />
    if (block.type === 'image') {
      const picture = block.media?.find(item => item.slot === 'media')
      const url = picture && (mediaStillUrl(picture as Parameters<typeof mediaStillUrl>[0]) ?? picture.thumbnail_url ?? picture.public_url)
      const cover = index === 0
      const set = (next: ArticleBlock['media']) => update(key, current => ({ ...current, media: [...(current.media ?? []).filter(item => item.slot !== 'media'), ...next ?? []] }))
      return <View style={{ gap: 12 }}>
        {url ? <View>
          <Image source={{ uri: url }} accessibilityLabel={canvas.block_labels.image} resizeMode={cover ? 'cover' : 'contain'} style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: cover ? 16 : 0 }} />
          {picture!.kind === 'video' ? <VideoMark ink={ink} /> : null}
          <View style={{ position: 'absolute', top: 8, right: 8 }}><IconButton icon={X} soft label={labels.remove_image} disabled={disabled} onPress={() => set([])} ink={ink} /></View>
        </View> : <View style={{ minHeight: 192, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}><Text style={muted}>{cover ? labels.choose_cover : labels.choose_image}</Text></View>}
        {library(choice => set([{ asset_id: choice.asset_id, slot: 'media', public_url: choice.public_url, thumbnail_url: choice.url, kind: 'image' }]))}
        {text(key, 'caption', block, labels.caption)}
      </View>
    }
    if (block.type === 'video') {
      const id = youTubeVideoId(block.data.url)
      const dated = Boolean(videoUploadDate(block.data.upload_date))
      return <View style={{ gap: 8 }}>
        {id ? <View style={{ marginBottom: 4 }}>
          <Image source={{ uri: youTubeThumbnailUrl(id) }} accessibilityLabel={String(block.data.title ?? '') || canvas.block_labels.video} resizeMode="cover" style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 16 }} />
          <VideoMark ink={ink} />
        </View> : <View style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted, marginBottom: 4 }}><Text style={muted}>{labels.paste_video}</Text></View>}
        {text(key, 'url', block, labels.video_link, { url: true })}
        {text(key, 'title', block, labels.video_title)}
        <DateTimeField {...dateKind('date', canvas.today)} label={labels.upload_date} placeholder={labels.upload_date} value={videoUploadDate(block.data.upload_date)?.slice(0, 10) ?? ''} setValue={next => setData(key, { upload_date: next || null })}
          disabled={disabled} optional clearable ink={ink} />
        {dated ? null : <Text style={muted}>{labels.upload_date_notice}</Text>}
        <TextField ink={ink} accessibilityLabel={labels.duration} placeholder="12:30" value={videoClock(block.data.duration)} editable={!disabled} onChangeText={next => setData(key, { duration: next || null })} />
        {text(key, 'caption', block, labels.caption)}
      </View>
    }
    if (block.type === 'faq') return <View style={{ gap: 4, borderRadius: 8, padding: 16, backgroundColor: ink.muted }}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' }}>{labels.faq_title}</Text><Text style={muted}>{labels.faq_detail}</Text></View>
    if (block.type === 'how_to') {
      const steps = block.data.steps as Array<{ name: string; text?: string | null }>
      const setSteps = (next: typeof steps) => setData(key, { steps: next })
      const step = (index: number, edit: Partial<typeof steps[number]>) => setSteps(steps.map((entry, position) => position === index ? { ...entry, ...edit } : entry))
      return <View style={{ gap: 8 }}>
        {steps.map((entry, index) => <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ ...muted, width: 20, textAlign: 'right' }}>{index + 1}.</Text>
          <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
            <TextField ink={ink} accessibilityLabel={labels.step_name} placeholder={labels.step_name} value={entry.name} editable={!disabled} onChangeText={name => step(index, { name })} />
            <TextField ink={ink} accessibilityLabel={labels.step_text_label} placeholder={labels.step_text} value={entry.text ?? ''} editable={!disabled} multiline rows={2} onChangeText={next => step(index, { text: next })} />
          </View>
          <IconButton icon={X} label={labels.remove_step} disabled={disabled} onPress={() => setSteps(steps.filter((_, position) => position !== index))} ink={ink} />
        </View>)}
        <OutlineButton icon={Plus} label={labels.add_step} disabled={disabled} onPress={() => setSteps([...steps, { name: '', text: '' }])} ink={ink} />
      </View>
    }
    if (block.type === 'subscribe') return <View style={{ ...box, gap: 12 }}>
      {canvas.subscribe_fields.map(entry => <View key={entry.key} style={{ gap: 4 }}><Text style={{ color: ink.text, fontSize: 14, lineHeight: 20 }}>{entry.label}</Text>{text(key, entry.key, block, entry.label, { rows: 2, placeholder: '' })}</View>)}
    </View>
    if (block.type === 'cta') return <View style={box}>
      {text(key, 'title', block, labels.cta_title)}
      {text(key, 'description', block, labels.cta_detail, { rows: 2 })}
      {text(key, 'label', block, labels.button_text)}
      {text(key, 'url', block, labels.button_link, { url: true, placeholder: 'https://' })}
    </View>
    if (block.type === 'transcript') return <View style={box}>
      {text(key, 'label', block, labels.transcript_name, { placeholder: canvas.transcript_label })}
      <TextField ink={ink} accessibilityLabel={labels.transcript_text} placeholder={labels.transcript_text} value={String(block.data.markdown ?? '')} editable={!disabled} multiline rows={6} onChangeText={markdown => setData(key, { markdown })} />
    </View>
    if (block.type === 'divider') return <View style={{ height: 1, marginVertical: 8, backgroundColor: ink.border }} />
    if (block.type === 'callout') return <View style={{ gap: 8, borderWidth: 1, borderColor: ink.border, borderRadius: 12, padding: 20, backgroundColor: ink.muted }}>
      {text(key, 'title', block, labels.callout_title)}
      {text(key, 'body', block, labels.callout_body, { rows: 3 })}
    </View>
    if (block.type === 'gallery') {
      const photos = (block.media ?? []).filter(item => item.slot === 'gallery')
      const set = (next: typeof photos) => update(key, current => ({ ...current, media: [...(current.media ?? []).filter(item => item.slot !== 'gallery'), ...next] }))
      return <View style={{ gap: 16 }}>
        {photos.map((item, index) => { const url = item.public_url ?? item.thumbnail_url
          return <View key={item.asset_id}>
            {url ? <Image source={{ uri: url }} accessibilityLabel={canvas.block_labels.gallery} resizeMode="cover" style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 8 }} /> : <View style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 8, backgroundColor: ink.muted }} />}
            <View style={{ position: 'absolute', top: 8, right: 8 }}><IconButton icon={X} soft label={labels.remove_image} disabled={disabled} onPress={() => set(photos.filter((_, position) => position !== index))} ink={ink} /></View>
          </View> })}
        {library(choice => { if (!photos.some(item => item.asset_id === choice.asset_id)) set([...photos, { asset_id: choice.asset_id, slot: 'gallery', public_url: choice.public_url, thumbnail_url: choice.url, kind: 'image' }]) })}
        {text(key, 'caption', block, labels.caption)}
      </View>
    }
    return <View style={box}><Text style={muted}>{canvas.block_labels[block.type] ?? block.type}</Text></View>
  }

  // Beside the blocks where the sheet leaves room for them, above the block where it does not.
  const beside: ViewStyle | undefined = width >= 976 ? { position: 'absolute', right: '100%', top: 0, marginRight: 8 } : undefined
  const section = (block: ArticleBlock, index: number) => {
    const key = keyOf(block), caret = isTextBlock(block)
    const open = inserting === key
    const active = focused === key && !disabled
    const watch = web ? {
      // Focusing the block draws its bin above it where there is no room beside, which would move a button out from under the press on it.
      onMouseDown: (event: { target: unknown; preventDefault(): void }) => { if ((event.target as Element).closest('button, [role="button"]')) event.preventDefault() },
      onFocus: () => setFocused(key),
      onBlur: (event: { currentTarget: unknown; relatedTarget?: unknown; nativeEvent?: { relatedTarget?: unknown } }) => {
        const to = (event.relatedTarget ?? event.nativeEvent?.relatedTarget) as Node | null
        if ((event.currentTarget as Node).contains?.(to)) return
        setFocused(current => current === key ? undefined : current)
        setInserting(current => current === key ? undefined : current)
      },
      ...caret ? {} : { tabIndex: disabled ? -1 as const : 0 as const, onKeyDown: (event: { target: unknown; currentTarget: unknown; preventDefault(): void; nativeEvent: KeyboardEvent }) => {
        // A field inside a block is not the block: an empty caption's backspace leaves the image.
        if (disabled || event.target !== event.currentTarget) return
        const { key: pressed, metaKey, ctrlKey, shiftKey, altKey } = event.nativeEvent
        if ((metaKey || ctrlKey) && shiftKey && (pressed === 'ArrowUp' || pressed === 'ArrowDown')) { event.preventDefault(); move(key, pressed === 'ArrowUp' ? -1 : 1) }
        else if (!metaKey && !ctrlKey && !altKey && (pressed === 'Backspace' || pressed === 'Delete')) { event.preventDefault(); remove(key, pressed === 'Backspace' ? 'back' : 'forward') }
      } },
    } : { onTouchStart: () => setFocused(key) }
    return <View key={key} testID={`article-block-${index}`} ref={(node: React.ComponentRef<typeof View> | null) => { if (node) sections.current.set(key, node); else sections.current.delete(key) }} {...watch as object} style={{ gap: 8, ...web && { outlineColor: 'transparent' } }}>
      {active && (open || isEmptyText(block)) ? <View style={beside}><RoundButton icon="i-lucide-plus" open={open} label={open ? labels.close_inserts : labels.open_inserts} ink={ink} onPress={() => setInserting(open ? undefined : key)} /></View> : null}
      {active && !caret ? <View style={beside}><RoundButton icon="i-lucide-trash-2" label={labels.remove_block} ink={ink} onPress={() => remove(key, index === 0 ? 'forward' : 'back')} /></View> : null}
      {active && open ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {canvas.inserts.map(item => <RoundButton key={item.value} icon={item.icon} label={item.label} ink={ink} onPress={() => insert(key, item.value)} />)}</View> : null}
      {content(block, index)}
      {refused?.key === key && refused.sent === JSON.stringify(block) ? <Text testID="article-block-problem" style={{ color: page.accent, fontSize: 14, lineHeight: 20 }}>{refused.message}</Text> : null}
    </View>
  }

  return <View testID="article-canvas" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ borderRadius: 8, backgroundColor: canvas.colors?.ground ?? page.muted, paddingHorizontal: 16, paddingVertical: 40 }}>
    <View style={{ width: '100%', maxWidth: 896, alignSelf: 'center', gap: 16 }}>
      <TextField ink={ink} accessibilityLabel={canvas.title_label} placeholder={canvas.title_label} aria-required value={title.value} editable={!disabled} multiline rows={1} submitBehavior="blurAndSubmit" frame="plain" problem={title.problem}
        onChangeText={next => title.change(next.replace(/[\r\n]+/g, ' '))} style={{ paddingHorizontal: 0, paddingVertical: 0, minHeight: 45, fontSize: 36, lineHeight: 45, fontWeight: '700', ...!title.problem && { borderBottomWidth: 0 } }} />
      {title.problem ? <Text nativeID={title.problem.id} style={{ color: page.accent, fontSize: 14, lineHeight: 20 }}>{title.problem.message}</Text> : null}
      {canvas.excerpt ? <Text style={{ color: ink.text, opacity: 0.75, fontSize: 20, lineHeight: 32 }}>{canvas.excerpt}</Text> : null}
      {blocks[0]?.type !== 'image' ? <Pressable accessibilityRole="button" disabled={disabled} onPress={() => { const next = addCoverBlock(latest.current); wanted.current = keyOf(next[0]!); apply(next) }}
        style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: ink.border, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
        <Picture name="i-lucide-image-plus" size={20} color={ink.secondary} /><Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24 }}>{labels.add_cover}</Text></Pressable> : null}
      {blocks.map(section)}
      {problem ? <Text nativeID={problem.id} style={{ color: page.accent, fontSize: 14, lineHeight: 20 }}>{problem.message}</Text> : null}
    </View>
  </View>
}
