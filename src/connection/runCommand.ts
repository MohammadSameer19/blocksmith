import type { CommandResult, RunCommandOptions } from '../executor/types.js';

export const FAILURE_PATTERNS: RegExp[] = [
  /That position is not loaded/i,
  /You do not have permission/i,
  /Unknown or incomplete command/i,
  /Too many blocks in the specified area/i,
  /Incorrect argument/i,
  /Expected .* but found/i,
  /No entity was found/i,
  /No items were found on/i,
  /The target block is not loaded/i,
  /Cannot place/i,
  /Unable to/i,
  /not allowed/i,
  /is not a valid/i,
  /Unknown block type/i,
  /could not be (?:found|placed|set)/i,
  /an unknown error occurred/i,
];

export const SUCCESS_PATTERNS: RegExp[] = [
  /Successfully/i,
  /Changed the block/i,
  /Removed \d+ items?/i,
  /Gamerule [\w:]+ is (?:(?:now|currently) )?set to/i,
  /has the following (?:entity|block)? ?data/i,
  /Forceload added/i,
  /Forceload removed/i,
  /Given .* to /i,
  /Added .* to /i,
  /Set .* to /i,
];

export interface RoundTrip {
  send(command: string): void;
  subscribe(handler: (message: string) => void): () => void;
}

function matchesAny(patterns: RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Sends a command and waits for matching feedback. When command feedback is
 * suppressed, `silentTimeoutMs` resolves the call quickly instead of stalling.
 */
export async function commandRoundTrip(
  roundTrip: RoundTrip,
  command: string,
  options: RunCommandOptions = {},
): Promise<CommandResult> {
  const started = Date.now();
  const settleMs = options.settleMs ?? 120;
  const silentTimeoutMs = options.silentTimeoutMs ?? 250;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const failure = [...FAILURE_PATTERNS, ...(options.failure ? [options.failure] : [])];
  const success = [...SUCCESS_PATTERNS, ...(options.expect ? [options.expect] : [])];

  return new Promise<CommandResult>((resolve) => {
    const raw: string[] = [];
    const timers: {
      settle?: NodeJS.Timeout;
      silent?: NodeJS.Timeout;
      overall?: NodeJS.Timeout;
    } = {};
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    let failureSeen = false;

    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      if (timers.settle) clearTimeout(timers.settle);
      if (timers.silent) clearTimeout(timers.silent);
      if (timers.overall) clearTimeout(timers.overall);
      unsubscribe?.();
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        ok,
        command,
        raw,
        elapsedMs: Date.now() - started,
        ...(error ? { error } : {}),
      });
    };

    const onAbort = () => finish(false, 'aborted');
    if (options.signal?.aborted) {
      finish(false, 'aborted');
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const handler = (message: string) => {
      if (settled) return;
      raw.push(message);
      if (timers.silent) clearTimeout(timers.silent);
      if (matchesAny(failure, message)) {
        failureSeen = true;
        finish(false, message);
        return;
      }
      if (options.expect && options.expect.test(message)) {
        finish(true);
        return;
      }
      if (matchesAny(success, message)) {
        finish(true);
        return;
      }
      if (timers.settle) clearTimeout(timers.settle);
      timers.settle = setTimeout(() => {
        finish(!failureSeen);
      }, settleMs);
    };

    try {
      unsubscribe = roundTrip.subscribe(handler);
    } catch (error) {
      finish(false, error instanceof Error ? error.message : String(error));
      return;
    }

    try {
      roundTrip.send(command);
    } catch (error) {
      finish(false, error instanceof Error ? error.message : String(error));
      return;
    }

    timers.silent = setTimeout(() => {
      if (settled) return;
      if (raw.length === 0 && options.requireResponse) {
        finish(false, 'no response from the server');
      } else if (raw.length === 0) {
        finish(true);
      } else {
        finish(!failureSeen);
      }
    }, silentTimeoutMs);

    timers.overall = setTimeout(() => {
      if (raw.length === 0 && options.requireResponse) finish(false, 'command timed out');
      else finish(!failureSeen);
    }, timeoutMs);
  });
}
