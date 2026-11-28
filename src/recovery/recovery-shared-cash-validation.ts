import { OperacionVentaConciliadaPayload } from '../sync/payloads/operacion-venta-conciliada.payload';
import { EntityManager } from 'typeorm';
import { initialSharedCash } from '../sync/shared-cash-state';
import { CajaAbiertaPayload } from '../sync/payloads/caja-abierta.payload';
import { CajaCompartidaActualizadaPayload } from '../sync/payloads/caja-compartida-actualizada.payload';
import { CajaCerradaPayload } from '../sync/payloads/caja-cerrada.payload';
import { CashOperationPayload } from '../sync/payloads/cash-operation.payload';
import { CashMovementEvidence } from '../sync/payloads/cash-movement-evidence';
import {
  recoveryAssert as check,
  recoveryCompare as compare,
  recoveryMetadata as metadata,
  recoveryHistory as history,
} from './recovery-business-validation';

/** Replay accepted history rather than trusting a JSON projection supplied by a backup. */
export async function validateRecoverySharedCash(
  m: EntityManager,
  session: any,
  open: any,
) {
  const id = session.id,
    p = CajaAbiertaPayload.fromJson(open.payload);
  check(p.sharedName, 'cash_sessions', id, 'shared_opening');
  const state = initialSharedCash(p.sharedName!, open.device_id, open.event_id);
  const evidence: CashMovementEvidence[] = [];
  const owners = new Map<string, string>();
  let last = open,
    finalEvent: any = null,
    finalClose: CajaCerradaPayload | null = null;
  for await (const e of history(
    m,
    `server_sequence>$1 AND (aggregate_id=$2 OR payload->'cash'->>'session_id'=$2::text OR payload->'settlement'->'cash'->>'session_id'=$2::text OR event_type='operacion_venta_conciliada')`,
    [open.server_sequence, id],
  )) {
    if (e.event_type === OperacionVentaConciliadaPayload.eventType) {
      const reconciliation = OperacionVentaConciliadaPayload.fromJson(
        e.payload,
      );
      for (const effect of [
        ...reconciliation.data.preserved_effects,
        ...reconciliation.data.recovery_effects,
      ].filter((x) => x.ledger === 'cash' && x.cash_session_id === id)) {
        evidence.push(
          CashMovementEvidence.fromJson({
            movement_id: effect.effect_id,
            event_id: e.event_id,
            direction: BigInt(effect.delta) > 0n ? 'in' : 'out',
            amount_minor: Number(
              BigInt(effect.delta) > 0n
                ? BigInt(effect.delta)
                : -BigInt(effect.delta),
            ),
            source_type: 'sale_reconciliation',
            source_id: reconciliation.data.operation_id,
          }),
        );
      }
    }
    const operation = CashOperationPayload.fromEvent(e);
    if (operation && operation.cash.sessionId === id) {
      check(
        Object.hasOwn(state.members, e.device_id) &&
          !Object.hasOwn(state.finishes, e.device_id) &&
          (!state.final_event_id || state.exception_reason),
        'cash_sessions',
        id,
        'operation_membership',
      );
      evidence.push(
        CashMovementEvidence.fromJson({
          movement_id: operation.cash.movementId,
          event_id: e.event_id,
          direction: operation.direction,
          amount_minor: operation.amountMinor,
          source_type: operation.sourceType,
          source_id: operation.sourceId,
        }),
      );
      owners.set(e.event_id, e.device_id);
    }
    if (
      e.aggregate_id !== id ||
      e.event_type !== CajaCompartidaActualizadaPayload.eventType
    )
      continue;
    const a = CajaCompartidaActualizadaPayload.fromJson(e.payload);
    check(
      a.openingEventId === open.event_id &&
        e.base_version === 1 &&
        e.base_server_sequence == null,
      'cash_sessions',
      id,
      'shared_envelope',
    );
    if (a.action === 'subscribe') {
      check(
        !Object.hasOwn(state.members, e.device_id) &&
          !state.final_event_id &&
          !Object.keys(state.proposals).length &&
          !Object.keys(state.finishes).length,
        'cash_sessions',
        id,
        'subscription_frozen',
      );
      state.members = { ...state.members, [e.device_id]: e.event_id };
    } else {
      check(
        Object.hasOwn(state.members, e.device_id),
        'cash_sessions',
        id,
        'not_member',
      );
      if (a.action === 'finish') {
        const own = [...owners]
          .filter(([, d]) => d === e.device_id)
          .map(([event]) => event)
          .sort();
        check(
          !Object.hasOwn(state.finishes, e.device_id) &&
            JSON.stringify(own) === JSON.stringify(a.eventIds),
          'cash_sessions',
          id,
          'finish_evidence',
        );
        state.finishes[e.device_id] = {
          event_id: e.event_id,
          event_ids: a.eventIds,
        };
      } else if (a.action === 'propose') {
        check(
          !state.final_event_id,
          'cash_sessions',
          id,
          'proposal_after_final',
        );
        a.close!.verify(
          session.opening_minor,
          evidence.filter((v) =>
            a.close!.movements.some((x) => x.movementId === v.movementId),
          ),
        );
        state.proposals[e.event_id] = {
          device_id: e.device_id,
          user_id: e.user_id,
          close: a.close!.toJson(),
        };
      } else {
        const selected = state.proposals[a.proposalId!];
        check(
          !state.final_event_id && selected,
          'cash_sessions',
          id,
          'final_selection',
        );
        const original = CajaCerradaPayload.fromJson(selected.close);
        check(
          original.countedMinor === a.close!.countedMinor &&
            original.closedAtMs === a.close!.closedAtMs,
          'cash_sessions',
          id,
          'immutable_count',
        );
        state.missing_devices = Object.keys(state.members)
          .filter((d) => !Object.hasOwn(state.finishes, d))
          .sort();
        check(
          a.action === 'exception' || !state.missing_devices.length,
          'cash_sessions',
          id,
          'incomplete_reconciliation',
        );
        a.close!.verify(session.opening_minor, evidence);
        state.final_event_id = e.event_id;
        state.selected_proposal_id = a.proposalId;
        state.exception_reason = a.reason;
        finalClose = a.close;
        finalEvent = e;
      }
    }
    last = e;
  }
  const final = finalEvent;
  compare(
    session,
    {
      ...metadata(last, final ? 2 : 1, open.event_id),
      device_id: open.device_id,
      opened_by_user_id: open.user_id,
      opened_at_ms: String(p.openedAtMs),
      opening_minor: String(p.openingMinor),
      previous_close_event_id: p.previousCloseEventId,
      shared_state: state,
      status: final ? 'closed' : 'open',
      closed_by_user_id: final?.user_id ?? null,
      closed_at_ms: finalClose ? String(finalClose.closedAtMs) : null,
      counted_minor: finalClose ? String(finalClose.countedMinor) : null,
      income_minor: finalClose?.incomeMinor ?? null,
      expense_minor: finalClose?.expenseMinor ?? null,
      expected_minor: finalClose?.expectedMinor ?? null,
      difference_minor: finalClose?.differenceMinor ?? null,
      close_snapshot: finalClose?.toJson() ?? null,
      notes: final ? (state.exception_reason ?? finalClose?.notes) : null,
    },
    'cash_sessions',
    id,
  );
}
