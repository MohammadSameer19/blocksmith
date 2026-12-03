import { sleep } from '../util/async.js';

/**
 * Simple monotonic rate limiter. The first call is immediate; later calls wait
 * until at least 1000/commandsPerSecond milliseconds have elapsed.
 */
export class RateLimiter {
  readonly commandsPerSecond: number;
  private readonly intervalMs: number;
  private nextAt = 0;

  constructor(commandsPerSecond: number) {
    this.commandsPerSecond = Math.max(1, Math.min(100, commandsPerSecond));
    this.intervalMs = 1000 / this.commandsPerSecond;
  }

  async wait(signal?: AbortSignal): Promise<void> {
    const now = Date.now();
    const delay = Math.max(0, this.nextAt - now);
    this.nextAt = Math.max(now, this.nextAt) + this.intervalMs;
    if (delay > 0) await sleep(delay, signal);
  }
}
