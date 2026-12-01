import type { BarcodeReservation } from './barcode-reservation';
import { mkdir, readFile, rename, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface BarcodeFenceState {
  allocator_id: string;
  next_value: string;
  reservations: Record<string, BarcodeReservation>;
}
/** Outside PostgreSQL backups. Caller holds the database's global advisory lock.
 * Persist BEFORE commit: a crash can waste a reservation, never return its range.
 */
export class BarcodeAllocationFence {
  constructor(
    readonly path = process.env.POS_BARCODE_FENCE_FILE ??
      resolve('runtime', 'barcode-allocation-fence.json'),
  ) {}
  async read(
    databaseNext: bigint,
    allocatorId: string,
  ): Promise<BarcodeFenceState> {
    try {
      const state = JSON.parse(
        await readFile(this.path, 'utf8'),
      ) as BarcodeFenceState;
      if (
        !state ||
        !/^[1-9][0-9]*$/.test(state.next_value) ||
        !state.reservations ||
        typeof state.reservations !== 'object'
      )
        throw Error('Registro externo de códigos inválido.');
      if (state.allocator_id !== allocatorId)
        throw Error('El registro externo corresponde a otro asignador.');
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (databaseNext !== 1n)
        throw Error(
          'Falta el registro externo de reservas. Conserve la base y restaure su registro antes de generar.',
        );
      return { allocator_id: allocatorId, next_value: '1', reservations: {} };
    }
  }
  async save(state: BarcodeFenceState): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temp = this.path + '.new';
    const file = await open(temp, 'w', 0o600);
    try {
      await file.writeFile(JSON.stringify(state));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, this.path);
  }
}
