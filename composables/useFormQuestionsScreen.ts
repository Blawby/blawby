import { contentScreenEndpoint, type ContentLeaf } from '~/shared/catalog-screen'

/** The document of a form's questions screen, for the record this mount belongs to (`build/form-question-routes.ts`): the website's inquiry form or an offering's booking. */
export function useFormQuestionsScreen(leaf: Extract<ContentLeaf, 'questions' | 'question' | 'questions-copy'>, extra: Record<string, string> = {}) {
  const route = useRoute()
  const kind = route.meta.formQuestions
  if (kind !== 'inquiry' && kind !== 'booking') throw new Error(`Questions are mounted at ${route.path} without the record that owns them`)
  const slug = String(route.params.org_slug)
  return { slug, endpoint: contentScreenEndpoint(slug, leaf, { owner: kind, ...(kind === 'booking' ? { product_id: String(route.params.product_id) } : {}), ...extra }) }
}
