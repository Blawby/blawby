import { layoutDocumentSchema } from '../../../shared/dashboard-layout'
import { todayScreenResponseSchema } from '../../../shared/today-screen'

export function readLayout(kind: string, value: unknown) {
  return kind === 'today' ? todayScreenResponseSchema.parse(value) : layoutDocumentSchema.parse(value)
}
