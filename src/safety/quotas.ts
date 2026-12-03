export interface QuotaDecision {
  allowed: boolean;
  remaining: number;
  limit: number;
}

interface Bucket {
  windowStart: number;
  used: number;
}

/** Per-player hourly block quotas; in-memory is sufficient for one bot process. */
export class QuotaTracker {
  readonly limit: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(limit: number, windowMs = 60 * 60 * 1000) {
    this.limit = Math.max(1, limit);
    this.windowMs = windowMs;
  }

  private bucket(player: string, now = Date.now()): Bucket {
    const existing = this.buckets.get(player);
    if (existing && now - existing.windowStart < this.windowMs) return existing;
    const fresh: Bucket = { windowStart: now, used: 0 };
    this.buckets.set(player, fresh);
    return fresh;
  }

  check(player: string, blocks: number, now = Date.now()): QuotaDecision {
    const bucket = this.bucket(player, now);
    const remaining = Math.max(0, this.limit - bucket.used);
    return { allowed: blocks <= remaining, remaining, limit: this.limit };
  }

  /** Consume quota. Returns false without changing anything when it would overflow. */
  consume(player: string, blocks: number, now = Date.now()): boolean {
    const decision = this.check(player, blocks, now);
    if (!decision.allowed) return false;
    this.bucket(player, now).used += Math.max(0, Math.floor(blocks));
    return true;
  }

  used(player: string, now = Date.now()): number {
    return this.bucket(player, now).used;
  }

  reset(player?: string): void {
    if (player) this.buckets.delete(player);
    else this.buckets.clear();
  }
}
