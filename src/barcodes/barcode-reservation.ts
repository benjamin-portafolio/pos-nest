/** Persisted reservation and retry receipt. Bigint ranges always cross JS as text. */
export interface BarcodeReservation {
  block_id: string;
  installation_id: string;
  request_id: string;
  kind: 'single' | 'block';
  range_start: string;
  range_end: string;
  format_version?: 1 | 2;
  generated_at_ms?: string | number | null;
}
