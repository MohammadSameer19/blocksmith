import type { Vec3 } from '../util/vec.js';

export interface CommandResult {
  ok: boolean;
  command: string;
  raw: string[];
  error?: string;
  elapsedMs: number;
}

export interface RunCommandOptions {
  /** Overall timeout for a response. */
  timeoutMs?: number;
  /** A line matching this regex counts as success. */
  expect?: RegExp;
  /** A line matching this regex counts as failure. */
  failure?: RegExp;
  /** Resolve with ok even when the server sends no response. */
  allowSilent?: boolean;
  /** Resolve as successful when no output arrives within this window. */
  silentTimeoutMs?: number;
  /** Wait this long after the last output line before resolving. */
  settleMs?: number;
  /** Fail when the server sends no response at all. */
  requireResponse?: boolean;
  signal?: AbortSignal;
}

export interface CommandRunner {
  run(command: string, options?: RunCommandOptions): Promise<CommandResult>;
}

export interface WorldReader {
  /** Canonical block state at a world position, or null when unloaded. */
  blockAt(position: Vec3): Promise<string | null>;
}

export interface BlockSample {
  position: Vec3;
  expected: string;
}

export interface VerificationResult {
  ok: boolean;
  sampled: number;
  matched: number;
  mismatches: Array<{ position: Vec3; expected: string; actual: string | null }>;
}

/** Records commands instead of executing them; used by --dry-run and tests. */
export class RecordingRunner implements CommandRunner {
  readonly commands: string[] = [];

  async run(command: string, options: RunCommandOptions = {}): Promise<CommandResult> {
    this.commands.push(command);
    return {
      ok: true,
      command,
      raw: [],
      elapsedMs: 0,
      ...(options.expect ? {} : {}),
    };
  }
}
