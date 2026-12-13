import React, { useEffect, useState } from 'react'
import { Text } from 'react-native'
import { icons } from './icons'
import { message, useUnreachable } from './catalog/ink'

type Glyph = (props: { size?: number; color?: string }) => React.ReactNode
let pictures: Record<string, Glyph> | undefined
let loading: Promise<Record<string, Glyph>> | undefined

/** The picture a document names: the shell's glyph, or one from the pictures chunk, fetched the first time a screen names a picture outside the shell set. */
export function Picture({ name, size, color }: { name?: string; size: number; color: string }) {
  const unreachable = useUnreachable()
  const Shell = name ? (icons as Record<string, Glyph>)[name] : undefined
  const [loaded, setLoaded] = useState(pictures)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    if (!name || Shell || loaded) return
    setFailure('')
    ;(loading ??= import('./pictures').then(module => pictures = module.pictures as Record<string, Glyph>)).then(setLoaded, (cause: unknown) => { loading = undefined; setFailure(message(cause, unreachable)) })
  }, [name, Shell, loaded])
  const Icon = Shell ?? (name ? loaded?.[name] : undefined)
  if (Icon) return <Icon size={size} color={color} />
  return failure ? <Text accessibilityRole="alert" style={{ color, fontSize: 14 }}>{failure}</Text> : null
}
