import { EntityManager } from 'typeorm';
import { EventEntity } from '../entities/event.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { LoyaltyPointsRedeemedPayload } from './payloads/loyalty-points-redeemed.payload';

/** Sale projections and accepted redemption events form one exact balance. */
export class LoyaltyRedemptionLedger {
  static async available(
    manager: EntityManager,
    clienteId: string,
  ): Promise<bigint> {
    const [row] = await manager.query<{ atoms: string }[]>(
      "SELECT COALESCE(SUM(points_atoms),0)::text atoms FROM loyalty_movements WHERE cliente_id=$1 AND state='available'",
      [clienteId],
    );
    const redemptions = await manager.find(EventEntity, {
      where: {
        aggregateType: LoyaltyPointsRedeemedPayload.aggregateType,
        aggregateId: clienteId,
        eventType: LoyaltyPointsRedeemedPayload.eventType,
        syncStatus: EventSyncStatus.SYNCED,
      },
    });
    return (
      BigInt(row.atoms) -
      redemptions.reduce(
        (sum, e) =>
          sum + LoyaltyPointsRedeemedPayload.fromJson(e.payload).pointsAtoms,
        0n,
      )
    );
  }
}
