import { defineHandler } from 'nitro'

// Tenant resolution found the document, and tenant routing admitted its host.
export default defineHandler((event) => {
  const hit = event.context.publicHtmlCacheHit as Response | undefined
  if (!hit) return
  const response = new Response(hit.body, hit)
  response.headers.set('x-edge-cache', 'HIT')
  return response
})
