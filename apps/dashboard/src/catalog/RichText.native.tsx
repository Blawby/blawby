import { use, type ComponentProps } from 'react'
import { Asset } from 'expo-asset'
import { File } from 'expo-file-system'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { Poppins_700Bold } from '@expo-google-fonts/poppins/700Bold'
import Editor from './RichText.dom'

const faces = [[400, Poppins_400Regular], [600, Poppins_600SemiBold], [700, Poppins_700Bold]] as const
let stylesheet: Promise<string> | undefined

export default function RichText(props: ComponentProps<typeof Editor>) {
  stylesheet ??= Promise.all(faces.map(async ([weight, source]) => {
    const { localUri } = await Asset.fromModule(source).downloadAsync()
    if (!localUri) throw new Error(`Missing editor font at weight ${weight}`)
    const font = await new File(localUri).base64()
    return `@font-face{font-family:Poppins;font-weight:${weight};src:url(data:font/ttf;base64,${font}) format("truetype")}`
  })).then(rules => rules.join(''))
  return <Editor {...props} fontCss={use(stylesheet)} />
}
