import React, { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Text } from './Typography'
import { icons } from './icons'
import { useMessage } from './catalog/ink'

type Glyph = (props: { size?: number; color?: string }) => React.ReactNode
type Props = { name?: string; size: number; color: string; required?: boolean }
let pictures: Record<string, Glyph> | undefined
let loading: Promise<Record<string, Glyph>> | undefined

/** The picture a document names: the shell's glyph, or one from the pictures chunk, fetched the first time a screen names a picture outside the shell set. */
export function Picture({ name, size, color, required }: Props) {
  const Shell = name ? (icons as Record<string, Glyph>)[name] : undefined
  if (Shell) return <Shell size={size} color={color} />
  return name || required ? <DeferredPicture name={name} size={size} color={color} required={required} /> : null
}

function DeferredPicture({ name, size, color, required }: Props) {
  const say = useMessage()
  const [loaded, setLoaded] = useState(pictures)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    if (!name || loaded) return
    setFailure('')
    ;(loading ??= import('./pictures').then(module => pictures = module.pictures as Record<string, Glyph>)).then(setLoaded, (cause: unknown) => { loading = undefined; setFailure(say(cause)) })
  }, [name, loaded])
  const Icon = name ? loaded?.[name] : undefined
  if (required && !Icon && (!name || loaded)) throw new Error('Unrecognized dashboard icon ' + name)
  if (failure) return <Text accessibilityRole="alert" style={{ color, fontSize: 14 }}>{failure}</Text>
  // Its place is kept while the chunk loads, so nothing below it moves. A press lands on what holds the picture: a browser drops a click whose pressed element is replaced before the release.
  return Icon || !loaded ? <View pointerEvents="none" style={{ width: size, height: size }}>{Icon ? <Icon size={size} color={color} /> : null}</View> : null
}
