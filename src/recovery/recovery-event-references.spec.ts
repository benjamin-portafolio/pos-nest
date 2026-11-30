import {
  recoveryEventReferences,
  recoveryReferenceId,
} from './recovery-event-references';
import { CajaCompartidaActualizadaPayload } from '../sync/payloads/caja-compartida-actualizada.payload';

const session = 'bc919257-daee-44ae-b3c2-b8d8416c5909';
const opening = '23a96c76-b194-44e2-a6ea-8cdf76da1605';
const eventId = 'e97cff93-c50a-4094-a403-597b0dc5c172';
const proposal = '10000000-0000-4000-8000-000000000001';
const close = {
  opening_event_id: opening,
  closed_at_ms: 1796000000000,
  counted_minor: 0,
  income_minor: '0',
  expense_minor: '0',
  expected_minor: '0',
  difference_minor: '0',
  notes: null,
  movements: [],
};
function event(action: string) {
  return {
    event_id: eventId,
    event_type: CajaCompartidaActualizadaPayload.eventType,
    aggregate_type: CajaCompartidaActualizadaPayload.aggregateType,
    aggregate_id: session,
    device_id: 'terminal',
    server_sequence: '40126',
    payload: {
      opening_event_id: opening,
      action,
      event_ids: [],
      close: ['propose', 'reconcile', 'exception'].includes(action)
        ? close
        : null,
      proposal_id: ['reconcile', 'exception'].includes(action)
        ? proposal
        : null,
      reason: action === 'exception' ? 'Autorizado' : null,
    },
  };
}
describe('Referencias de recuperación de caja compartida', () => {
  test.each(['subscribe', 'finish', 'propose', 'reconcile', 'exception'])(
    '%s conserva affects y uses de la misma caja',
    (action) => {
      const refs = recoveryEventReferences(event(action));
      expect(refs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ref_type: 'cash_session',
            ref_id: session,
            relationship: 'affects',
          }),
          expect.objectContaining({
            ref_type: 'cash_session',
            ref_id: session,
            relationship: 'uses',
          }),
        ]),
      );
      expect(refs).toHaveLength(action === 'subscribe' ? 3 : 2);
      expect(refs.some((r) => r.ref_type === 'cash_device')).toBe(
        action === 'subscribe',
      );
      expect(
        refs.every(
          (r) =>
            r.event_id === eventId &&
            r.server_sequence === '40126' &&
            r.source === 'server',
        ),
      ).toBe(true);
      expect(new Set(refs.map((r) => r.event_ref_id)).size).toBe(refs.length);
    },
  );
  test('reproduce la referencia acreditada del paquete sin admitir otra caja', () => {
    const refs = recoveryEventReferences(event('finish'));
    expect(refs).toContainEqual({
      event_ref_id: '08dec90d-dda2-5b01-829c-aec425328a30',
      event_id: eventId,
      ref_type: 'cash_session',
      ref_id: session,
      relationship: 'uses',
      server_sequence: '40126',
      source: 'server',
    });
    expect(refs.some((r) => r.ref_id === proposal)).toBe(false);
    expect(
      recoveryReferenceId([eventId, 'cash_session', proposal, 'uses']),
    ).not.toBe('08dec90d-dda2-5b01-829c-aec425328a30');
  });
});
