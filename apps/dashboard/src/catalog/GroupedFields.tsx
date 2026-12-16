import React from 'react'
import { View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'

/** Join adjacent fields selected by the document without changing their order. */
export function GroupedFields({ fields, ink, render }: {
  fields: CatalogField[]; ink: CatalogInk; render(field: CatalogField): React.ReactNode
}) {
  const groups: CatalogField[][] = []
  for (const field of fields) {
    const previous = groups.at(-1)
    if (field.selection_group && previous?.[0]?.selection_group?.id === field.selection_group.id) previous.push(field)
    else if (field.joined && previous?.[0]?.joined) previous.push(field)
    else groups.push([field])
  }
  return <>{groups.map(group => group[0]!.selection_group
    ? <View key={group[0]!.key} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{group.map(render)}</View>
    : group[0]!.joined
    ? <View key={group[0]!.key} style={{ borderWidth: 1, borderColor: ink.field_border, borderRadius: 12 }}>
      {group.map((field, index) => <View key={field.key} style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4,
        borderTopWidth: index ? 1 : 0, borderTopColor: ink.border }}>
        <Text style={{ color: ink.secondary, fontSize: 12, lineHeight: 18, fontWeight: '500' as const }}>{field.label}
          {field.optional ? null : <Text style={{ color: ink.accent }}>&#8201;*</Text>}
        </Text>
        {render(field)}
      </View>)}
    </View>
    : render(group[0]!))}</>
}
