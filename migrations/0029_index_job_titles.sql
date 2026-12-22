DROP TRIGGER search_index_messages_insert;
--> statement-breakpoint
CREATE TRIGGER search_index_messages_insert AFTER INSERT ON messages BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(body, '') || char(10) || COALESCE(json_extract(payload_json, '$.meta.name'), '') || char(10) || COALESCE(json_extract(payload_json, '$.job.title'), '') || char(10) || COALESCE(json_extract(payload_json, '$.job.guest'), '') FROM messages WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 1, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't01;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
DROP TRIGGER search_index_messages_update;
--> statement-breakpoint
CREATE TRIGGER search_index_messages_update AFTER UPDATE OF organization_id, id, body, payload_json ON messages BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 1; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(body, '') || char(10) || COALESCE(json_extract(payload_json, '$.meta.name'), '') || char(10) || COALESCE(json_extract(payload_json, '$.job.title'), '') || char(10) || COALESCE(json_extract(payload_json, '$.job.guest'), '') FROM messages WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 1, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't01;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
