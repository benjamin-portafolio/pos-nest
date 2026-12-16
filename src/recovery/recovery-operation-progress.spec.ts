import { HttpException } from '@nestjs/common';
import { RecoveryOperationProgress } from './recovery-operation-progress';

describe('recovery operation progress', () => {
  it('reports real counters while running and rejects a second write', async () => {
    const progress = new RecoveryOperationProgress();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const result = progress.run('session', 'finalize', async (report) => {
      report({
        phase: 'loading_rows',
        completed: 100,
        total: 900,
        unit: 'rows',
      });
      await gate;
      report({ phase: 'committing' });
      return { state: 'completed' };
    });
    expect(progress.snapshot('session')).toMatchObject({
      status: 'running',
      completed: 100,
      total: 900,
    });
    await expect(
      progress.run('session', 'finalize', async () => null),
    ).rejects.toMatchObject({ status: 409 });
    finish();
    await expect(result).resolves.toEqual({ state: 'completed' });
    expect(progress.snapshot('session')).toMatchObject({
      status: 'succeeded',
      phase: 'committing',
    });
    expect(progress.snapshot('session')).not.toHaveProperty('total');
  });

  it('preserves a real failure without exposing SQL or credentials', async () => {
    const progress = new RecoveryOperationProgress();
    await expect(
      progress.run('session', 'validate', async () => {
        throw new HttpException(
          { code: 'invalid_event_payload', details: 'private' },
          422,
        );
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(progress.snapshot('session').error).toEqual({
      code: 'invalid_event_payload',
      status: 422,
    });
    await expect(
      progress.run('other', 'finalize', async () => {
        throw new Error('private query parameters');
      }),
    ).rejects.toThrow();
    expect(progress.snapshot('other').error).toEqual({
      code: 'recovery_processing_failed',
      status: 500,
    });
  });
});
