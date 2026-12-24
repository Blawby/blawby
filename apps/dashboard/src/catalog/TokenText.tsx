import { lazy } from 'react'

/** The browser loads the editor when a form first has one; the apps' own page of it is in the app. */
export default lazy(() => import('./TokenText.dom'))
