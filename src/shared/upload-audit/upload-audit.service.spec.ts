import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { auditKeys, UploadAuditService } from './upload-audit.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22, 16, 0, 0);

const configWith = (env: Record<string, string> = {}) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

/** Chainable stand-in for ioredis' multi(): records every command and its arguments. */
const fakeRedis = () => {
  const commands: [string, ...unknown[]][] = [];
  const tx = {
    exec: jest.fn().mockResolvedValue([]),
  } as Record<string, jest.Mock>;
  for (const name of ['hset', 'pexpire', 'zadd', 'zremrangebyscore']) {
    tx[name] = jest.fn((...args: unknown[]) => {
      commands.push([name, ...args]);
      return tx;
    });
  }
  const redis = {
    multi: jest.fn(() => tx),
    exists: jest.fn().mockResolvedValue(1),
    hset: jest.fn().mockResolvedValue(1),
    disconnect: jest.fn(),
  };
  return { redis, tx, commands };
};

describe('UploadAuditService', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('saves the record and indexes it by campaign, uid, IP and device', async () => {
    const { redis, tx, commands } = fakeRedis();
    const service = new UploadAuditService(redis as unknown as Redis, configWith());

    await service.recordUpload(
      {
        documentId: 546960933,
        campaign: 'UA',
        uid: ' Rick@Example.com ',
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0',
        deviceId: 'device-1',
        source: 'lens.web',
        fraudDecision: 'Not Fraud',
      },
      NOW,
    );

    expect(commands[0]).toEqual([
      'hset',
      'upload:546960933',
      {
        documentId: '546960933',
        campaign: 'UA',
        uid: ' Rick@Example.com ',
        uploadedAt: '2026-12-22T16:00:00.000Z',
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0',
        deviceId: 'device-1',
        source: 'lens.web',
        fraudDecision: 'Not Fraud',
        status: 'uploaded',
      },
    ]);
    expect(commands[1]).toEqual(['pexpire', 'upload:546960933', 365 * DAY_MS]);

    const indexed = commands.filter(([name]) => name === 'zadd').map(([, key]) => key);
    expect(indexed).toEqual([
      'uploads:ua:all',
      'uploads:ua:uid:rick@example.com',
      'uploads:ua:ip:203.0.113.7',
      'uploads:ua:device:device-1',
    ]);
    expect(commands).toContainEqual(['zadd', 'uploads:ua:all', NOW, '546960933']);
    expect(commands).toContainEqual(['zremrangebyscore', 'uploads:ua:all', '-inf', NOW - 365 * DAY_MS]);
    expect(tx.exec).toHaveBeenCalledTimes(1);
  });

  it('skips the IP and device indexes when they are missing, and omits empty fields', async () => {
    const { redis, commands } = fakeRedis();
    const service = new UploadAuditService(redis as unknown as Redis, configWith());

    await service.recordUpload({ documentId: 1, campaign: 'ua', uid: 'a@example.com' }, NOW);

    const indexed = commands.filter(([name]) => name === 'zadd').map(([, key]) => key);
    expect(indexed).toEqual(['uploads:ua:all', 'uploads:ua:uid:a@example.com']);
    expect(Object.keys(commands[0][2] as object)).toEqual(['documentId', 'campaign', 'uid', 'uploadedAt', 'status']);
  });

  it('uses UPLOAD_AUDIT_RETENTION_DAYS for expiry', async () => {
    const { redis, commands } = fakeRedis();
    const service = new UploadAuditService(
      redis as unknown as Redis,
      configWith({ UPLOAD_AUDIT_RETENTION_DAYS: '30' }),
    );

    await service.recordUpload({ documentId: 1, campaign: 'ua', uid: 'a@example.com' }, NOW);

    expect(commands[1]).toEqual(['pexpire', 'upload:1', 30 * DAY_MS]);
  });

  it('adds the outcome to an existing record', async () => {
    const { redis } = fakeRedis();
    const service = new UploadAuditService(redis as unknown as Redis, configWith());

    await service.recordOutcome(7, { status: 'rejected', reason: 'Duplicada', tags: ['DUPLICATED', 'REJECTED'] }, NOW);

    expect(redis.hset).toHaveBeenCalledWith(auditKeys.record(7), {
      status: 'rejected',
      reason: 'Duplicada',
      tags: 'DUPLICATED,REJECTED',
      processedAt: '2026-12-22T16:00:00.000Z',
    });
  });

  it('does not create a record for an outcome of an unknown ticket', async () => {
    const { redis } = fakeRedis();
    redis.exists.mockResolvedValue(0);
    const service = new UploadAuditService(redis as unknown as Redis, configWith());

    await service.recordOutcome(8, { status: 'approved', points: 100, via: 'webhook' }, NOW);

    expect(redis.hset).not.toHaveBeenCalled();
  });

  it('never throws when Redis fails', async () => {
    const { redis, tx } = fakeRedis();
    tx.exec.mockRejectedValue(new Error('redis down'));
    redis.exists.mockRejectedValue(new Error('redis down'));
    const service = new UploadAuditService(redis as unknown as Redis, configWith());

    await expect(
      service.recordUpload({ documentId: 1, campaign: 'ua', uid: 'a@example.com' }),
    ).resolves.toBeUndefined();
    await expect(service.recordOutcome(1, { status: 'approved' })).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(2);
  });

  it('does nothing without Redis', async () => {
    const service = new UploadAuditService(null, configWith());

    await expect(
      service.recordUpload({ documentId: 1, campaign: 'ua', uid: 'a@example.com' }),
    ).resolves.toBeUndefined();
    await expect(service.recordOutcome(1, { status: 'approved' })).resolves.toBeUndefined();
  });
});
