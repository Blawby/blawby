import { definePlugin } from 'nitro'

// H3's documented opt-in lets the route resolver reject malformed segments.
export default definePlugin((app) => {
  if (!app.h3) throw new Error('The Nitro HTTP app is required')
  app.h3.config.allowMalformedURL = true
})
