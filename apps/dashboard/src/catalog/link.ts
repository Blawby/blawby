import { createContext, useContext } from 'react'
import { Platform } from 'react-native'

/** The origin this screen's links resolve against, so a web link can be a real anchor. */
export const LinkOrigin = createContext('')
/** The shell's word for closing, which a form shows on its Cancel until its own document names it. */
export const CloseLabel = createContext<string | undefined>(undefined)

/** A navigating control: on web a real anchor (new tab, middle-click and Enter work); a plain click still goes through the host. */
export function useLink() {
  const origin = useContext(LinkOrigin)
  return (to: string | null | undefined, onPress: () => void) => {
    const target = to && origin ? new URL(to, origin) : undefined
    const href = Platform.OS === 'web' && target ? (target.origin === origin ? target.pathname + target.search : target.href) : undefined
    return { ...(href ? { href } : {}), role: 'link' as const, onPress: (event?: { preventDefault?(): void }) => { if (href) event?.preventDefault?.(); onPress() } }
  }
}
