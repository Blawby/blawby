import React from 'react'
import { SvgXml } from 'react-native-svg'
import icons from '../../../build/icon-data/custom-icons.json'

const { blawby } = icons

/** Blawby's own choice pictures (dryer, crib, sauna…), drawn from the icon set the website uses, under the class names the registries give. */
export const blawbyIcons: Record<string, (props: { size?: number; color?: string }) => React.JSX.Element> = Object.fromEntries(Object.entries(blawby.icons).map(([name, { body }]) => {
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${blawby.width} ${blawby.height}">${body}</svg>`
  return [`i-blawby-${name}`, ({ size = 24, color }: { size?: number; color?: string }) => <SvgXml xml={xml} width={size} height={size} color={color} />]
}))
