import type { LlmProvider, LlmRequest, LlmResponse } from './types.js';

export interface MockProviderOptions {
  name?: string;
  model?: string;
  capability?: 'small' | 'medium' | 'large';
  responses?: string[];
  responder?: (request: LlmRequest) => string | Promise<string>;
  available?: boolean;
  latencyMs?: number;
}

/** Deterministic provider for tests and offline demos. */
export class MockProvider implements LlmProvider {
  readonly name: string;
  readonly model: string;
  readonly capability: 'small' | 'medium' | 'large';
  readonly calls: LlmRequest[] = [];
  private readonly responses: string[];
  private readonly responder?: (request: LlmRequest) => string | Promise<string>;
  private readonly available: boolean;
  private readonly latencyMs: number;

  constructor(options: MockProviderOptions = {}) {
    this.name = options.name ?? 'mock';
    this.model = options.model ?? 'mock-1';
    this.capability = options.capability ?? 'large';
    this.responses = options.responses ? [...options.responses] : [];
    this.responder = options.responder;
    this.available = options.available ?? true;
    this.latencyMs = options.latencyMs ?? 0;
  }

  enqueue(text: string): void {
    this.responses.push(text);
  }

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.calls.push(request);
    const text = this.responder
      ? await this.responder(request)
      : this.responses.length > 0
        ? (this.responses.shift() as string)
        : '{}';
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    return {
      text,
      provider: this.name,
      model: this.model,
      latencyMs: this.latencyMs,
      usage: { promptTokens: 0, completionTokens: 0 },
    };
  }
}
