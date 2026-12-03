import { BlockSmithError } from '../util/errors.js';
import type { LlmProvider, LlmRequest, LlmResponse, ProviderAttempt } from './types.js';

export interface ChainResult extends LlmResponse {
  attempts: ProviderAttempt[];
}

export class NoProviderAvailableError extends BlockSmithError {
  readonly attempts: ProviderAttempt[];

  constructor(message: string, attempts: ProviderAttempt[]) {
    super('LLM_NO_PROVIDER', message);
    this.name = 'NoProviderAvailableError';
    this.attempts = attempts;
  }
}

/** Tries providers in order, remembering health so an offline provider is skipped. */
export class LlmChain {
  readonly providers: LlmProvider[];
  private readonly health = new Map<string, boolean>();

  constructor(providers: LlmProvider[]) {
    this.providers = providers;
  }

  get size(): number {
    return this.providers.length;
  }

  async refreshAvailability(): Promise<Array<{ provider: string; available: boolean }>> {
    const results = await Promise.all(
      this.providers.map(async (provider) => {
        let available = false;
        try {
          available = await provider.isAvailable();
        } catch {
          available = false;
        }
        this.health.set(provider.name, available);
        return { provider: provider.name, available };
      }),
    );
    return results;
  }

  async available(): Promise<LlmProvider[]> {
    if (this.health.size === 0) await this.refreshAvailability();
    return this.providers.filter((provider) => this.health.get(provider.name) !== false);
  }

  async complete(request: LlmRequest): Promise<ChainResult> {
    if (this.health.size === 0) await this.refreshAvailability();
    const attempts: ProviderAttempt[] = [];
    for (const provider of this.providers) {
      if (this.health.get(provider.name) === false) {
        attempts.push({ provider: provider.name, ok: false, ms: 0, error: 'unavailable' });
        continue;
      }
      const started = Date.now();
      try {
        const response = await provider.complete(request);
        attempts.push({ provider: provider.name, ok: true, ms: Date.now() - started });
        this.health.set(provider.name, true);
        return { ...response, attempts };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        attempts.push({
          provider: provider.name,
          ok: false,
          ms: Date.now() - started,
          error: message,
        });
        // A transient error should not permanently disable a provider.
        if (
          /not installed|ECONNREFUSED|fetch failed|unavailable|API key is not set/i.test(message)
        ) {
          this.health.set(provider.name, false);
        }
      }
    }
    throw new NoProviderAvailableError(
      `No LLM provider succeeded. Tried: ${attempts
        .map((attempt) => `${attempt.provider}${attempt.error ? ` (${attempt.error})` : ''}`)
        .join('; ')}`,
      attempts,
    );
  }
}
