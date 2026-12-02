import { AddCompactBarcodes1796256000000 } from '../migrations/1796256000000-AddCompactBarcodes';
import { AddBarcodeGenerationDate1796169600000 } from '../migrations/1796169600000-AddBarcodeGenerationDate';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { BarcodeController } from './barcode.controller';
import { BarcodeReservationService } from './barcode-reservation.service';
import { BarcodeAllocationFence } from './barcode-allocation-fence';
import { ServerStateService } from '../recovery/server-state.service';
import { CreateBarcodeAllocation1796083200000 } from '../migrations/1796083200000-CreateBarcodeAllocation';

const integration =
  process.env.RUN_BARCODE_POSTGRES === '1' ? describe : describe.skip;
integration(
  'barcode HTTP contract with PostgreSQL and durable reservation fence',
  () => {
    let db: DataSource, app: INestApplication, directory: string;
    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), 'barcode-http-'));
      db = new DataSource({
        type: 'postgres',
        host: '127.0.0.1',
        port: 55439,
        username: 'pos_barcode_test',
        database: 'postgres',
        extra: { options: '-c search_path=barcode_http_test' },
      });
      await db.initialize();
      await db.query('CREATE SCHEMA barcode_http_test');
      await db.query(
        'CREATE TABLE product_variants(variant_id uuid PRIMARY KEY,barcode text)',
      );
      await db.query(
        'CREATE TABLE server_state(singleton boolean PRIMARY KEY,mode text NOT NULL,dataset_id uuid,recovery_enabled boolean NOT NULL,server_instance_id uuid,generation_id uuid,active_recovery_id uuid,revision integer NOT NULL DEFAULT 0,schema_fingerprint text)',
      );
      await db.query(
        "INSERT INTO server_state(singleton,mode,recovery_enabled) VALUES(true,'active',false)",
      );
      await db.transaction((m) =>
        new CreateBarcodeAllocation1796083200000()
          .up(m.queryRunner!)
          .then(() =>
            new AddBarcodeGenerationDate1796169600000()
              .up(m.queryRunner!)
              .then(() =>
                new AddCompactBarcodes1796256000000().up(m.queryRunner!),
              ),
          ),
      );
      const module = await Test.createTestingModule({
        controllers: [BarcodeController],
        providers: [
          {
            provide: BarcodeReservationService,
            useValue: new BarcodeReservationService(
              db,
              new BarcodeAllocationFence(join(directory, 'fence.json')),
            ),
          },
          { provide: ServerStateService, useValue: new ServerStateService(db) },
        ],
      }).compile();
      app = module.createNestApplication();
      await app.init();
    });
    afterAll(async () => {
      await app?.close();
      if (db?.isInitialized) {
        await db.query('DROP SCHEMA barcode_http_test CASCADE');
        await db.destroy();
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    });
    it('round trips single/block JSON and resolves the same HTTP retry', async () => {
      const body = {
        installation_id: 'tablet_http',
        request_id: randomUUID(),
        kind: 'single',
      };
      const first = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send(body)
        .expect(201);
      const retry = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send(body)
        .expect(201);
      expect(retry.body as unknown).toEqual(first.body as unknown);
      expect(first.body as unknown).toEqual(
        expect.objectContaining({
          installation_id: 'tablet_http',
          kind: 'single',
          range_start: '1',
          range_end: '1',
          barcode: '29000000000000000000000000000001',
        }),
      );
      const block = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send({ ...body, request_id: randomUUID(), kind: 'block' })
        .expect(201);
      expect(block.body as unknown).toEqual(
        expect.objectContaining({
          range_start: '2',
          range_end: '1001',
          kind: 'block',
        }),
      );
    });
    it('rejects malformed intents without changing allocator state', async () => {
      const before = await db.query<unknown[]>(
        'SELECT * FROM barcode_allocator',
      );
      await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send({})
        .expect(400);
      await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send({
          installation_id: 'tablet_http',
          request_id: 'invalid',
          kind: 'single',
        })
        .expect(400);
      expect(
        await db.query<unknown[]>('SELECT * FROM barcode_allocator'),
      ).toEqual(before);
    });
    it('honors the recovery gate before reserving', async () => {
      const before = await db.query<unknown[]>(
        'SELECT * FROM barcode_allocator',
      );
      await db.query("UPDATE server_state SET mode='recovering'");
      // Identity protocol is required once the legacy recovery-free path is closed.
      await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send({
          installation_id: 'tablet_http',
          request_id: randomUUID(),
          kind: 'single',
        })
        .expect(426);
      expect(
        await db.query<unknown[]>('SELECT * FROM barcode_allocator'),
      ).toEqual(before);
    });
    it('negotiates compact format without changing legacy HTTP clients', async () => {
      await db.query("UPDATE server_state SET mode='active'");
      const body = {
        installation_id: 'compact_http',
        request_id: randomUUID(),
        kind: 'block',
        format_version: 2,
      };
      const block = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send(body)
        .expect(201);
      expect(block.body.format_version).toBe(2);
      expect(
        BigInt(block.body.range_end) - BigInt(block.body.range_start),
      ).toBe(99n);
      const single = { ...body, request_id: randomUUID(), kind: 'single' };
      const first = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send(single)
        .expect(201);
      expect(first.body.barcode).toMatch(/^2900[0-9]{8}$/);
      const retry = await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send(single)
        .expect(201);
      expect(retry.body).toEqual(first.body);
      await request(app.getHttpServer() as Server)
        .post('/sync/barcodes/reserve')
        .send({ ...single, format_version: 3 })
        .expect(400);
    });
  },
);
