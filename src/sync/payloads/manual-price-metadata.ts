import { requiredRecord, requiredUuidV4 } from './inventory-movement.payload';

/** Device-declared evidence; no remote role/PIN authorization is inferred. */
export class ManualPriceMetadata {
  static parse(value: unknown): {
    operation_id: string;
    user_id: string;
    device_id: string;
    changed_at_ms: number;
    reason: string | null;
  } {
    const m = requiredRecord(value, 'manual_price_metadata');
    const keys = [
      'operation_id',
      'user_id',
      'device_id',
      'changed_at_ms',
      'reason',
    ];
    if (
      Object.keys(m).length !== keys.length ||
      !keys.every((k) => Object.hasOwn(m, k))
    )
      throw new Error('Evidencia manual incompleta.');
    requiredUuidV4(m.operation_id, 'operation_id');
    for (const key of ['user_id', 'device_id']) {
      const v = m[key];
      if (typeof v !== 'string' || !v || v.trim() !== v || v.length > 500)
        throw new Error('Contexto manual inválido.');
    }
    if (
      typeof m.changed_at_ms !== 'number' ||
      !Number.isSafeInteger(m.changed_at_ms) ||
      m.changed_at_ms <= 0 ||
      (m.reason !== null &&
        (typeof m.reason !== 'string' ||
          !m.reason ||
          m.reason.trim() !== m.reason ||
          m.reason.length > 200))
    )
      throw new Error('Evidencia manual inválida.');
    return {
      operation_id: m.operation_id as string,
      user_id: m.user_id as string,
      device_id: m.device_id as string,
      changed_at_ms: m.changed_at_ms,
      reason: m.reason as string | null,
    };
  }
}
