import React from 'react'
import { Platform } from 'react-native'
import { SvgXml } from 'react-native-svg'
import sets from '../../../build/icon-data/custom-icons.json'

type Set = { width?: number; height?: number; icons: Record<string, { body: string; width?: number; height?: number }> }

/** The pictures the website draws from its own icon sets (Blawby's choice pictures, provider logos), under the class names documents give: `i-<set>-<name>`. */
export const customIcons: Record<string, (props: { size?: number; color?: string }) => React.JSX.Element> = Object.fromEntries(Object.entries(sets as Record<string, Set>).flatMap(([set, { width = 24, height = 24, icons }]) =>
  Object.entries(icons).map(([name, icon]) => {
    const w = icon.width ?? width, h = icon.height ?? height
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${icon.body}</svg>`
    return [`i-${set}-${name}`, ({ size = 24, color }: { size?: number; color?: string }) => <SvgXml xml={xml} width={size} height={size} {...(Platform.OS === 'web' ? { style: { color } as object } : { color })} />]
  })))
