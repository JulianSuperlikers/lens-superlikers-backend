import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const UPLOAD_AUDIT_REDIS = Symbol('UPLOAD_AUDIT_REDIS');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 365;

/** Details of one ticket upload, saved when Veryfi returns the document. */
export interface UploadRecord {
  documentId: number | string;
  campaign: string;
  uid: string;
  ip?: string;
  userAgent?: string;
  deviceId?: string;
  source?: string;
  fraudDecision?: string;
}

/** Result of processing the ticket, added to its record later. */
export interface UploadOutcome {
  status: 'approved' | 'rejected' | 'error';
  points?: number;
  reason?: string;
  tags?: string[];
  via?: 'upload' | 'webhook';
}

const normalize = (value: string) => value.trim().toLowerCase();

/** Redis keys. Indexes are sorted sets of document ids, scored by upload time (ms). */
export const auditKeys = {
  record: (documentId: number | string) => `upload:${documentId}`,
  all: (campaign: string) => `uploads:${normalize(campaign)}:all`,
  uid: (campaign: string, uid: string) => `uploads:${normalize(campaign)}:uid:${normalize(uid)}`,
  ip: (campaign: string, ip: string) => `uploads:${normalize(campaign)}:ip:${ip}`,
  device: (campaign: string, deviceId: string) => `uploads:${normalize(campaign)}:device:${deviceId}`,
};

/** Builds the Redis client from REDIS_URL, or null when it is not set. */
export const createUploadAuditRedis = (config: ConfigService): Redis | null => {
  const logger = new Logger('UploadAudit');
  const url = config.get<string>('REDIS_URL');
  if (!url) {
    logger.warn({ event: 'upload_audit_disabled', message: 'REDIS_URL is not set: upload details are not saved' });
    return null;
  }

  const redis = new Redis(url, {
    // Railway's private network can be IPv6-only: let the resolver pick the family.
    family: 0,
    // Fail fast while Redis is down instead of queueing: saving details must never slow an upload.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
  });

  let lastErrorLog = 0;
  redis.on('error', (err: Error) => {
    // ioredis emits on every reconnect attempt: log at most once a minute.
    if (Date.now() - lastErrorLog < 60_000) return;
    lastErrorLog = Date.now();
    logger.error({ event: 'upload_audit_redis_error', message: err.message });
  });
  redis.on('ready', () => logger.log({ event: 'upload_audit_redis_ready' }));

  return redis;
};

/**
 * Saves the details of every ticket upload in Redis, so they survive deploys
 * (Railway logs rotate). Kept for UPLOAD_AUDIT_RETENTION_DAYS (default 365).
 * Failures are logged and swallowed: saving details never blocks or breaks an upload.
 */
@Injectable()
export class UploadAuditService implements OnModuleDestroy {
  private readonly logger = new Logger('UploadAudit');
  private readonly retentionMs: number;

  constructor(
    @Inject(UPLOAD_AUDIT_REDIS) private readonly redis: Redis | null,
    config: ConfigService,
  ) {
    const days = Number(config.get('UPLOAD_AUDIT_RETENTION_DAYS'));
    this.retentionMs = (Number.isInteger(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS) * DAY_MS;
  }

  async recordUpload(record: UploadRecord, now = Date.now()): Promise<void> {
    if (!this.redis) return;

    const key = auditKeys.record(record.documentId);
    const fields = {
      documentId: String(record.documentId),
      campaign: record.campaign,
      uid: record.uid,
      uploadedAt: new Date(now).toISOString(),
      ip: record.ip,
      userAgent: record.userAgent,
      deviceId: record.deviceId,
      source: record.source,
      fraudDecision: record.fraudDecision,
      status: 'uploaded',
    };

    const indexes = [
      auditKeys.all(record.campaign),
      auditKeys.uid(record.campaign, record.uid),
      record.ip ? auditKeys.ip(record.campaign, record.ip) : undefined,
      record.deviceId ? auditKeys.device(record.campaign, record.deviceId) : undefined,
    ].filter((index): index is string => Boolean(index));

    try {
      const tx = this.redis.multi().hset(key, this.compact(fields)).pexpire(key, this.retentionMs);
      for (const index of indexes) {
        tx.zadd(index, now, String(record.documentId))
          .zremrangebyscore(index, '-inf', now - this.retentionMs)
          .pexpire(index, this.retentionMs);
      }
      await tx.exec();
    } catch (err) {
      this.logFailure('record_upload', record.documentId, err);
    }
  }

  async recordOutcome(documentId: number | string, outcome: UploadOutcome, now = Date.now()): Promise<void> {
    if (!this.redis) return;

    const fields = {
      status: outcome.status,
      points: outcome.points,
      reason: outcome.reason?.slice(0, 300),
      tags: outcome.tags?.join(','),
      via: outcome.via,
      processedAt: new Date(now).toISOString(),
    };

    try {
      // Webhook approvals can arrive for tickets uploaded before this feature: only update existing records.
      const key = auditKeys.record(documentId);
      if (!(await this.redis.exists(key))) return;
      await this.redis.hset(key, this.compact(fields));
    } catch (err) {
      this.logFailure('record_outcome', documentId, err);
    }
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }

  private compact(fields: Record<string, string | number | undefined>): Record<string, string> {
    return Object.fromEntries(
      Object.entries(fields)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([name, value]) => [name, String(value)]),
    );
  }

  private logFailure(operation: string, documentId: number | string, err: unknown) {
    this.logger.error({ event: 'upload_audit_failed', operation, documentId, message: (err as Error)?.message });
  }
}
