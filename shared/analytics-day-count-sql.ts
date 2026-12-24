export const ANALYTICS_DAY_COUNT_CONFLICT = `ON CONFLICT(organization_id, kind, date, key) DO UPDATE SET updated_at = MAX(analytics_summaries.updated_at, excluded.updated_at),
        payload_json = json_set(analytics_summaries.payload_json, '$.page_views',
          (analytics_summaries.payload_json ->> '$.page_views') + (excluded.payload_json ->> '$.page_views'))`
