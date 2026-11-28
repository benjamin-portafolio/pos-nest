/** Durable audit state. Provisional counts are append-only; final totals live in cash_sessions. */
export interface SharedCashState {
  name: string;
  members: Record<string, string>;
  finishes: Record<string, { event_id: string; event_ids: string[] }>;
  proposals: Record<
    string,
    { device_id: string; user_id: string; close: Record<string, unknown> }
  >;
  final_event_id: string | null;
  selected_proposal_id: string | null;
  exception_reason: string | null;
  missing_devices: string[];
}
export function initialSharedCash(
  name: string,
  device: string,
  eventId: string,
): SharedCashState {
  return {
    name,
    members: { [device]: eventId },
    finishes: {},
    proposals: {},
    final_event_id: null,
    selected_proposal_id: null,
    exception_reason: null,
    missing_devices: [],
  };
}
