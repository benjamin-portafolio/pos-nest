import { recoveryError } from './recovery-errors';

export interface RecoveryProgressStep {
  phase: string;
  completed?: number;
  total?: number;
  unit?: string;
}
export type RecoveryProgressReporter = (step: RecoveryProgressStep) => void;

interface OperationState extends RecoveryProgressStep {
  kind: 'validate' | 'finalize';
  status: 'running' | 'succeeded' | 'failed';
  started_at: string;
  updated_at: string;
  error?: { status: number; code: string };
  finished?: number;
}

/** Advisory process-local telemetry; sessions and atomic commits remain in PG. */
export class RecoveryOperationProgress {
  private readonly entries = new Map<string, OperationState>();

  snapshot(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    const { finished: _finished, ...status } = entry;
    return status;
  }

  async run<T>(
    id: string,
    kind: 'validate' | 'finalize',
    action: (report: RecoveryProgressReporter) => Promise<T>,
  ): Promise<T> {
    for (const [key, value] of this.entries) {
      if (
        value.status !== 'running' &&
        Date.now() - (value.finished ?? 0) > 300000
      )
        this.entries.delete(key);
    }
    if (this.entries.get(id)?.status === 'running')
      recoveryError(409, 'recovery_operation_in_progress');
    const entry: OperationState = {
      kind,
      status: 'running',
      phase: 'waiting_for_lock',
      started_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.entries.set(id, entry);
    try {
      const result = await action((step) => {
        // A phase's count never represents a percentage of the whole operation.
        delete entry.completed;
        delete entry.total;
        delete entry.unit;
        Object.assign(entry, step, { updated_at: new Date().toISOString() });
      });
      entry.status = 'succeeded';
      return result;
    } catch (error) {
      entry.status = 'failed';
      entry.error = {
        status: error.getStatus?.() ?? 500,
        code: error.getResponse?.()?.code ?? 'recovery_processing_failed',
      };
      throw error;
    } finally {
      entry.finished = Date.now();
      entry.updated_at = new Date().toISOString();
    }
  }
}
