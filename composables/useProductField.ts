import { catalogProductDocument } from '~/shared/catalog-screen'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

/** One field of the product this editor holds: its signed document endpoint, and the document the editor's own read already carries. */
export function useProductField(field: () => string | undefined) {
  const p = inject(productEditorKey)!
  const route = useRoute()
  const name = computed(() => field())
  return computed(() => ({
    endpoint: catalogProductDocument(p.organizationId, String(route.params.product_id), p.locationId.value, name.value).endpoint,
    document: name.value ? p.fieldDocuments.value[name.value] : undefined,
  }))
}
