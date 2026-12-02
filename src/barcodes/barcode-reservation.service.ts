import type { BarcodeReservation } from './barcode-reservation';
import { BarcodeAllocationFence } from './barcode-allocation-fence';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
interface AllocatorRow {
  next_value: string;
  allocator_id: string;
  frozen: boolean;
}
import { randomUUID } from 'crypto';
import {
  barcodeBlockSize,
  barcodeFormatVersion,
  barcodeLimit,
  internalBarcode,
  type BarcodeFormatVersion,
} from './barcode-format';

@Injectable()
export class BarcodeReservationService implements OnModuleInit {
  constructor(
    private readonly db: DataSource,
    @Optional()
    private readonly fence: BarcodeAllocationFence = new BarcodeAllocationFence(),
  ) {}
  async onModuleInit(): Promise<void> {
    await this.db.transaction(async (m) => {
      await m.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('barcode-space',0))",
      );
      const [allocator] = await m.query<AllocatorRow[]>(
        'SELECT next_value::text,allocator_id FROM barcode_allocator WHERE singleton FOR UPDATE',
      );
      await this.fence.save(await this.reconcile(m, allocator));
    });
  }
  private async reconcile(m: EntityManager, allocator: AllocatorRow) {
    const ledger = await this.fence.read(
      BigInt(allocator.next_value),
      allocator.allocator_id,
    );
    if (BigInt(ledger.next_value) > BigInt(allocator.next_value)) {
      // A prior PostgreSQL backup lost reservations that the external ledger retains.
      for (const b of Object.values(ledger.reservations)) {
        await m.query(
          'INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,generated_at_ms,format_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING',
          [
            b.block_id,
            b.installation_id,
            b.request_id,
            b.kind,
            b.range_start,
            b.range_end,
            b.generated_at_ms ?? null,
            b.format_version ?? 1,
          ],
        );
        if (b.kind === 'single')
          await m.query(
            'INSERT INTO barcode_issues(barcode,block_id,emitted,generated_at_ms) VALUES($1,$2,true,$3) ON CONFLICT DO NOTHING',
            [
              internalBarcode(BigInt(b.range_start), b.format_version ?? 1),
              b.block_id,
              b.generated_at_ms ?? null,
            ],
          );
      }
      await m.query(
        'UPDATE barcode_allocator SET next_value=$1 WHERE singleton',
        [ledger.next_value],
      );
      allocator.next_value = ledger.next_value;
    }
    return ledger;
  }

  async reserve(
    installationId: string,
    requestId: string,
    kind: 'single' | 'block',
    formatVersion: BarcodeFormatVersion = 1,
  ) {
    try {
      formatVersion = barcodeFormatVersion(formatVersion);
    } catch {
      throw new BadRequestException('Formato de código incompatible.');
    }
    if (
      !/^[A-Za-z0-9_-]{1,160}$/.test(installationId ?? '') ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        requestId ?? '',
      ) ||
      !['single', 'block'].includes(kind)
    )
      throw new BadRequestException('Reserva inválida.');
    return this.db.transaction(async (m) => {
      // The same lock protects assignments, imports and the one global allocator.
      await m.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('barcode-space',0))",
      );
      const [allocator] = await m.query<AllocatorRow[]>(
        'SELECT next_value::text,frozen,allocator_id FROM barcode_allocator WHERE singleton FOR UPDATE',
      );
      const ledger = await this.reconcile(m, allocator);
      const [prior] = await m.query<BarcodeReservation[]>(
        'SELECT * FROM barcode_blocks WHERE installation_id=$1 AND request_id=$2',
        [installationId, requestId],
      );
      if (prior) {
        if (prior.kind !== kind)
          throw new ConflictException('request_id usado con otra intención.');
        return this.response(prior);
      }
      if (allocator.frozen)
        throw new ConflictException(
          'El catálogo fue recuperado sin el registro global de reservas. Restaure el registro completo antes de generar códigos.',
        );
      let start = BigInt(allocator.next_value);
      const size = kind === 'block' ? barcodeBlockSize(formatVersion) : 1n;
      while (true) {
        const end = start + size - 1n;
        if (end > barcodeLimit(formatVersion))
          throw new ConflictException('Espacio de códigos agotado.');
        const [collision] = await m.query<{ barcode: string }[]>(
          `SELECT barcode FROM barcode_claims WHERE barcode ~ $3 AND barcode BETWEEN $1 AND $2 ORDER BY barcode DESC LIMIT 1`,
          [
            internalBarcode(start, formatVersion),
            internalBarcode(end, formatVersion),
            formatVersion === 2
              ? '^2900[0-9]{8}$'
              : '^2900000000000000[0-9]{16}$',
          ],
        );
        if (!collision) break;
        start =
          BigInt(collision.barcode.slice(formatVersion === 2 ? 4 : 16)) + 1n;
      }
      const end = start + size - 1n;
      const blockId = randomUUID();
      const generatedAtMs = kind === 'single' ? Date.now() : null;
      ledger.next_value = (end + 1n).toString();
      ledger.reservations[`${installationId}:${requestId}`] = {
        block_id: blockId,
        installation_id: installationId,
        request_id: requestId,
        kind,
        range_start: start.toString(),
        range_end: end.toString(),
        generated_at_ms: generatedAtMs,
        format_version: formatVersion,
      };
      await this.fence.save(ledger);
      await m.query(
        'UPDATE barcode_allocator SET next_value=$1 WHERE singleton',
        [(end + 1n).toString()],
      );
      const [block] = await m.query<BarcodeReservation[]>(
        `INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,generated_at_ms,format_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          blockId,
          installationId,
          requestId,
          kind,
          start.toString(),
          end.toString(),
          generatedAtMs,
          formatVersion,
        ],
      );
      if (kind === 'single')
        await m.query(
          'INSERT INTO barcode_issues(barcode,block_id,emitted,generated_at_ms) VALUES($1,$2,true,$3)',
          [internalBarcode(start, formatVersion), blockId, generatedAtMs],
        );
      return this.response(block);
    });
  }

  private response(b: BarcodeReservation) {
    return {
      block_id: b.block_id,
      installation_id: b.installation_id,
      range_start: String(b.range_start),
      range_end: String(b.range_end),
      kind: b.kind,
      format_version: b.format_version ?? 1,
      ...(b.kind === 'single'
        ? {
            barcode: internalBarcode(
              BigInt(b.range_start),
              b.format_version ?? 1,
            ),
            generated_at_ms:
              b.generated_at_ms == null ? null : Number(b.generated_at_ms),
          }
        : {}),
    };
  }
}
