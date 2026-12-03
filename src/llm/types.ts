export type LlmRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  /** JSON Schema for structured output. */
  schema?: Record<string, unknown>;
  schemaName?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface LlmResponse {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  usage?: LlmUsage;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  readonly capability: 'small' | 'medium' | 'large';
  isAvailable(): Promise<boolean>;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export interface ProviderAttempt {
  provider: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export class ProviderUnavailableError extends Error {
  readonly provider: string;

  constructor(provider: string, message: string) {
    super(message);
    this.name = 'ProviderUnavailableError';
    this.provider = provider;
  }
}

export function withTimeout(
  parent: AbortSignal | undefined,
  ms: number,
): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Request timed out after ${ms}ms`)),
    ms,
  );
  const onAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fence = /^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  return fence?.[1]?.trim() ?? trimmed;
}
