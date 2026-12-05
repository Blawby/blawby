import { catalogProductDocument } from '~/shared/catalog-screen'

/** One field of the product in the route: its signed document endpoint, at the catalog's location scope. */
export function useProductField(field: () => string | undefined) {
  const route = useRoute()
  const organizationId = useDashboardOrganizationId()
  // No location is the whole organization; online is a booking scope, never a location id.
  const locationScope = useLocationScope()
  return computed(() => ({ endpoint: catalogProductDocument(organizationId, String(route.params.product_id), locationScope.value === 'online' ? null : locationScope.value, field()).endpoint }))
}
