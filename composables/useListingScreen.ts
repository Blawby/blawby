import { listingScreenEndpoint } from '~/shared/catalog-screen'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

/** One screen of the stay listing in the route, and the refresh of what its Vue neighbours still hold. */
export function useListingScreen(screen: string) {
  const route = useRoute()
  const p = inject(productEditorKey)!
  return { endpoint: listingScreenEndpoint(String(route.params.org_slug), String(route.params.product_id), screen), saved: () => Promise.all([p.reload(), p.refreshArrival()]).then(() => undefined) }
}
