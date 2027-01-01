// `#dashboard-frame-icons` is emitted by the Nitro build (nuxt.config.ts) as a few of these icons; under node --test it is the whole set.
import { createRequire } from 'node:module'

export default createRequire(import.meta.url)('@iconify-json/lucide/icons.json')
