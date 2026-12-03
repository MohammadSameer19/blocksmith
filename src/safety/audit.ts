import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from '../util/logger.js';
import type { Vec3 } from '../util/vec.js';

export interface AuditEntry {
  ts: string;
  player: string;
  action: string;
  result: 'ok' | 'failed' | 'cancelled' | 'denied';
  planName?: string;
  planHash?: string;
  size?: Vec3;
  blocks?: number;
  provider?: string;
  model?: string;
  durationMs?: number;
  detail?: string;
}

/** Append-only JSONL audit trail. Never includes API keys or chat secrets. */
export class AuditLogger {
  readonly path: string;
  private readonly logger: Logger | undefined;

  constructor(path: string, logger?: Logger) {
    this.path = path;
    this.logger = logger;
  }

  async append(entry: Omit<AuditEntry, 'ts'> & { ts?: string }): Promise<void> {
    const record: AuditEntry = { ts: entry.ts ?? new Date().toISOString(), ...entry };
    try {
      await mkdir(dirname(this.path), { recursive: true });
      await appendFile(this.path, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      this.logger?.warn({ err: String(error) }, 'Could not write the audit log');
    }
  }
}
