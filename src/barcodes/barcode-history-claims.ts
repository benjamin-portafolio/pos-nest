/** Reconstruct historical occupancy after migration or logical recovery, never rewriting events. */
export const BARCODE_HISTORY_CLAIMS_SQL = `INSERT INTO barcode_claims(barcode,variant_id)
      SELECT v->>'barcode',(v->>'variant_id')::uuid FROM events e
      CROSS JOIN LATERAL (VALUES(e.payload->'variants'),(e.payload->'before'->'variants'),(e.payload->'after'->'variants')) states(variants)
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(states.variants)='array' THEN states.variants ELSE '[]'::jsonb END) v
      WHERE e.event_type IN ('producto_creado','producto_actualizado') AND e.sync_status='synced'
      AND v->>'barcode' ~ '^[0-9]{1,32}$' AND v->>'variant_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ON CONFLICT DO NOTHING`;
