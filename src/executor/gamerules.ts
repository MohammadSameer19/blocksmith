import { existsSync } from 'node:fs';
import { readJsonFile, writeJsonFile } from '../util/paths.js';
import type { Logger } from '../util/logger.js';
import type { CommandRunner } from './types.js';

export const GUARDED_GAMERULES = ['sendCommandFeedback', 'logAdminCommands'] as const;
export type GuardedGamerule = (typeof GUARDED_GAMERULES)[number];

const GAMERULE_RESPONSE = /Gamerule\s+([\w:]+)\s+is\s+currently\s+set\s+to:\s*(true|false)/i;
const PERMISSION_FAILURE =
  /do not have permission|Unknown or incomplete command|not allowed|permission/i;

export function parseGameruleValue(raw: string[] | string): boolean | undefined {
  const text = Array.isArray(raw) ? raw.join('\n') : raw;
  const match = GAMERULE_RESPONSE.exec(text);
  if (!match) return undefined;
  return match[2]?.toLowerCase() === 'true';
}

export interface GameruleState {
  /** ISO timestamp of when the guard was engaged. */
  savedAt: string;
  values: Partial<Record<GuardedGamerule, boolean>>;
}

async function queryGamerule(
  runner: CommandRunner,
  name: GuardedGamerule,
): Promise<boolean | undefined> {
  const result = await runner.run(`gamerule ${name}`, { timeoutMs: 5_000 });
  if (!result.ok) return undefined;
  return parseGameruleValue(result.raw);
}

function isPermissionFailure(result: { raw: string[]; error?: string }): boolean {
  return PERMISSION_FAILURE.test(`${result.raw.join('\n')}\n${result.error ?? ''}`);
}

export interface GameruleGuardOptions {
  runner: CommandRunner;
  /** Crash-recovery file. Omit to keep state only in memory. */
  statePath?: string;
  logger?: Logger;
}

/**
 * Suppresses command feedback during builds. Values are captured before the
 * change, persisted for crash recovery, and always restored by `restore()`.
 */
export class GameruleGuard {
  private readonly runner: CommandRunner;
  private readonly statePath: string | undefined;
  private readonly logger: Logger | undefined;
  private snapshot: Partial<Record<GuardedGamerule, boolean>> = {};
  private engaged = false;

  constructor(options: GameruleGuardOptions) {
    this.runner = options.runner;
    this.statePath = options.statePath;
    this.logger = options.logger;
  }

  get active(): boolean {
    return this.engaged;
  }

  async engage(): Promise<boolean> {
    if (this.engaged) return true;
    const values: Partial<Record<GuardedGamerule, boolean>> = {};
    for (const name of GUARDED_GAMERULES) {
      const value = await queryGamerule(this.runner, name);
      if (value !== undefined) values[name] = value;
    }
    if (Object.keys(values).length === 0) {
      this.logger?.debug('Could not read gamerules; command feedback will stay on');
      return false;
    }
    if (this.statePath) {
      const state: GameruleState = { savedAt: new Date().toISOString(), values };
      await writeJsonFile(this.statePath, state);
    }
    for (const name of GUARDED_GAMERULES) {
      if (values[name] === undefined) continue;
      const result = await this.runner.run(`gamerule ${name} false`, { timeoutMs: 5_000 });
      if (!result.ok && isPermissionFailure(result)) {
        this.logger?.debug({ gamerule: name }, 'Not permitted to change gamerule');
      }
    }
    this.snapshot = values;
    this.engaged = true;
    return true;
  }

  async restore(): Promise<void> {
    if (!this.engaged) return;
    this.engaged = false;
    for (const [name, value] of Object.entries(this.snapshot) as Array<
      [GuardedGamerule, boolean]
    >) {
      await this.runner.run(`gamerule ${name} ${value}`, { timeoutMs: 5_000 }).catch((error) => {
        this.logger?.warn({ err: String(error), gamerule: name }, 'Failed to restore gamerule');
      });
    }
    this.snapshot = {};
    if (this.statePath && existsSync(this.statePath)) {
      await writeJsonFile(this.statePath, { savedAt: new Date().toISOString(), values: {} });
    }
  }
}

/** Restore gamerules left suppressed by a previous crashed process. */
export async function recoverGamerules(
  runner: CommandRunner,
  statePath: string,
  logger?: Logger,
): Promise<boolean> {
  if (!existsSync(statePath)) return false;
  let state: GameruleState;
  try {
    state = await readJsonFile<GameruleState>(statePath);
  } catch {
    return false;
  }
  let restored = false;
  for (const [name, value] of Object.entries(state.values ?? {}) as Array<
    [GuardedGamerule, boolean]
  >) {
    const result = await runner
      .run(`gamerule ${name} ${value}`, { timeoutMs: 5_000 })
      .catch(() => null);
    if (result?.ok) restored = true;
    else logger?.warn({ gamerule: name }, 'Could not restore a gamerule after a crash');
  }
  await writeJsonFile(statePath, { savedAt: new Date().toISOString(), values: {} });
  return restored;
}
