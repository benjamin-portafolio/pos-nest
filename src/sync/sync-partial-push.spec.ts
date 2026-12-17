import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { EventsGateway } from '../events/events.gateway';
import type { SyncConflictService } from './sync-conflict.service';
import type { PushEventDto, PushEventResultDto } from './dto/push-events.dto';
import { SyncService } from './sync.service';

describe('push con resultados independientes', () => {
  afterEach(() => jest.restoreAllMocks());

  function setup() {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const findOneBy = jest
      .fn()
      .mockImplementation(({ eventId }: { eventId: string }) => ({
        eventId,
        eventType: 'espacio_creado',
        serverSequence: '10',
      }));
    const notifyEventsAvailable = jest.fn();
    const service = new SyncService(
      { getRepository: () => ({ findOneBy }) } as unknown as DataSource,
      { notifyEventsAvailable } as unknown as EventsGateway,
      {} as SyncConflictService,
    );
    const process = jest.spyOn(
      service as unknown as {
        processEvent: (
          device: string,
          event: PushEventDto,
        ) => Promise<PushEventResultDto>;
      },
      'processEvent',
    );
    return { service, process, notifyEventsAvailable, findOneBy };
  }

  const events = ['first', 'broken', 'conflict', 'last'].map((event_id) => ({
    event_id,
  })) as PushEventDto[];

  it('conserva el fallo como pendiente y confirma los demás, incluso tras un conflicto', async () => {
    const { service, process, notifyEventsAvailable } = setup();
    process.mockImplementation((_device, event) => {
      if (event.event_id === 'broken')
        return Promise.reject(new Error('column p.id does not exist'));
      return Promise.resolve({
        event_id: event.event_id,
        status: event.event_id === 'conflict' ? 'conflict' : 'accepted',
        server_sequence: 10,
        created_at_server: new Date().toISOString(),
      });
    });
    const response = await service.pushEvents({ device_id: 'tablet', events });
    expect(response.results.map((r) => r.status)).toEqual([
      'accepted',
      'pending',
      'conflict',
      'accepted',
    ]);
    expect(process).toHaveBeenCalledTimes(4);
    expect(response.results[1]).toMatchObject({
      event_id: 'broken',
      server_sequence: null,
      created_at_server: null,
    });
    expect(response.results[1].reason).toContain('pendiente');
    expect(response.results[1].reason).not.toContain('p.id');
    expect(notifyEventsAvailable).toHaveBeenCalledTimes(1);
  });

  it.each(['lookup', 'websocket'])(
    'conserva confirmaciones si falla el aviso: %s',
    async (failure) => {
      const { service, process, notifyEventsAvailable, findOneBy } = setup();
      process.mockImplementation((_device, event) =>
        Promise.resolve({
          event_id: event.event_id,
          status: 'accepted',
          server_sequence: 10,
          created_at_server: new Date().toISOString(),
        }),
      );
      if (failure === 'lookup')
        findOneBy.mockRejectedValue(new Error('lookup failed'));
      else notifyEventsAvailable.mockRejectedValue(new Error('socket failed'));
      const response = await service.pushEvents({
        device_id: 'tablet',
        events,
      });
      expect(response.results.map((r) => r.status)).toEqual(
        Array(4).fill('accepted'),
      );
    },
  );
});
