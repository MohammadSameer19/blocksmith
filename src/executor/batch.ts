import type { Logger } from '../util/logger.js';
import { GameruleGuard } from './gamerules.js';
import { RateLimiter } from './throttle.js';
import type { CommandRunner } from './types.js';

export interface BatchOptions {
  commandsPerSecond?: number;
  gameruleStatePath?: string;
  maxCommands?: number;
  signal?: AbortSignal;
  logger?: Logger;
  onProgress?: (index: number, total: number) => void;
}

export interface BatchResult {
  ok: boolean;
  aborted: boolean;
  commandsRun: number;
  failedCommand?: string;
  error?: string;
}

/** Run an arbitrary list of commands with pacing and the gamerule guard. */
export async function runCommandBatch(
  runner: CommandRunner,
  commands: string[],
  options: BatchOptions = {},
): Promise<BatchResult> {
  const maxCommands = options.maxCommands ?? 8_000;
  if (commands.length > maxCommands) {
    return {
      ok: false,
      aborted: false,
      commandsRun: 0,
      error: `Batch needs ${commands.length} commands, above the limit of ${maxCommands}`,
    };
  }
  const limiter = new RateLimiter(options.commandsPerSecond ?? 10);
  const guard = new GameruleGuard({
    runner,
    ...(options.gameruleStatePath ? { statePath: options.gameruleStatePath } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  let commandsRun = 0;
  let failedCommand: string | undefined;
  let error: string | undefined;
  let aborted = false;
  try {
    await guard.engage().catch(() => false);
    for (const command of commands) {
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      await limiter.wait(options.signal);
      const result = await runner.run(command, { timeoutMs: 15_000, silentTimeoutMs: 100 });
      commandsRun++;
      if (!result.ok) {
        failedCommand = command;
        error = result.error ?? result.raw.slice(-1).join(' ');
        break;
      }
      options.onProgress?.(commandsRun, commands.length);
    }
  } catch (caught) {
    if (options.signal?.aborted) aborted = true;
    else error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    await guard.restore().catch(() => undefined);
  }
  return {
    ok: !error && !aborted,
    aborted,
    commandsRun,
    ...(failedCommand ? { failedCommand } : {}),
    ...(error ? { error } : {}),
  };
}
