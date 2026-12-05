import { listingScreenEndpoint } from '~/shared/catalog-screen'

/** One screen of the stay listing in the route. */
export function useListingScreen(screen: string) {
  const route = useRoute()
  return { endpoint: listingScreenEndpoint(String(route.params.org_slug), String(route.params.product_id), screen) }
}
