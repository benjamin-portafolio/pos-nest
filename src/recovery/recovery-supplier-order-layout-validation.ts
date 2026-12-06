import { EntityManager } from 'typeorm';
import { SupplierOrderLayoutSavedPayload } from '../sync/payloads/supplier-order-layout-saved.payload';
import {
  recoveryAssert as check,
  recoveryCompare as compare,
  recoveryHistory as history,
} from './recovery-business-validation';

export async function validateRecoverySupplierOrderLayouts(m: EntityManager) {
  const entity = 'supplier_order_layouts';
  const [orphan] = await m.query(
    `SELECT l.id FROM supplier_order_layouts l WHERE NOT EXISTS(SELECT 1 FROM events e WHERE e.aggregate_type='supplier_order_layout' AND e.aggregate_id=l.id AND e.sync_status='synced') LIMIT 1`,
  );
  check(!orphan, entity, orphan?.id, 'missing_history');
  for await (const creator of history(
    m,
    `aggregate_type='supplier_order_layout' AND payload->>'base_event_id' IS NULL`,
    [],
  )) {
    const id = creator.aggregate_id;
    let last: any = null,
      version = 0;
    let ids: readonly string[] = [];
    for await (const e of history(
      m,
      `aggregate_type='supplier_order_layout' AND aggregate_id=$1`,
      [id],
    )) {
      check(
        e.event_type === SupplierOrderLayoutSavedPayload.eventType,
        entity,
        id,
        'event_type',
      );
      const p = SupplierOrderLayoutSavedPayload.fromJson(e.payload);
      check(
        p.supplierId === id &&
          p.baseEventId === (last?.event_id ?? null) &&
          e.base_version === (version === 0 ? 1 : version) &&
          SupplierOrderLayoutSavedPayload.same(ids, p.before),
        entity,
        id,
        'base',
      );
      check(
        last
          ? e.base_server_sequence === null ||
              e.base_server_sequence === last.server_sequence
          : e.base_server_sequence === null,
        entity,
        id,
        'base_sequence',
      );
      for (const dep of p.dependencyEventIds) {
        const [d] = await m.query(
          `SELECT event_id FROM events WHERE event_id=$1 AND sync_status='synced' AND server_sequence<$2`,
          [dep, e.server_sequence],
        );
        check(d, entity, id, 'dependency');
      }
      version++;
      last = e;
      ids = p.after;
    }
    const [row] = await m.query(
      'SELECT * FROM supplier_order_layouts WHERE id=$1',
      [id],
    );
    compare(
      row,
      {
        id,
        supplier_id: id,
        active: true,
        version,
        created_event_id: creator.event_id,
        last_event_id: last.event_id,
        last_server_sequence: last.server_sequence,
      },
      entity,
      id,
    );
    const items = await m.query(
      'SELECT * FROM supplier_order_layout_items WHERE layout_id=$1 ORDER BY position',
      [id],
    );
    check(items.length === ids.length, entity, id, 'items');
    for (let i = 0; i < ids.length; i++)
      compare(
        items[i],
        { layout_id: id, variant_id: ids[i], position: String(i) },
        'supplier_order_layout_items',
        ids[i],
      );
  }
}
