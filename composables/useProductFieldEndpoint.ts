import { catalogProductDocument } from '~/shared/catalog-screen'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

/** The signed catalog document for one field of the product this editor holds, in the editor's location scope. */
export function useProductFieldEndpoint(field: () => string | undefined) {
  const p = inject(productEditorKey)!
  const route = useRoute()
  return computed(() => catalogProductDocument(p.organizationId, String(route.params.product_id), p.locationId.value, field()).endpoint)
}
