import type { OllamaConfig } from '../config/schema.js';
import {
  ProviderUnavailableError,
  withTimeout,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './types.js';

interface OllamaChatResponse {
  model?: string;
  message?: { role: string; content: string };
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

interface OllamaTagsResponse {
  models?: Array<{ name: string; model?: string; size?: number }>;
}

export class OllamaProvider implements LlmProvider {
  readonly name = 'ollama';
  readonly model: string;
  readonly capability: OllamaConfig['capability'];
  private readonly config: OllamaConfig;

  constructor(config: OllamaConfig) {
    this.config = config;
    this.model = config.model;
    this.capability = config.capability;
  }

  private url(path: string): string {
    return `${this.config.baseUrl.replace(/\/$/, '')}${path}`;
  }

  async listModels(): Promise<string[]> {
    const { signal, cancel } = withTimeout(undefined, Math.min(this.config.timeoutMs, 8_000));
    try {
      const response = await fetch(this.url('/api/tags'), { signal });
      if (!response.ok) return [];
      const json = (await response.json()) as OllamaTagsResponse;
      return (json.models ?? []).map((model) => model.name);
    } catch {
      return [];
    } finally {
      cancel();
    }
  }

  async isAvailable(): Promise<boolean> {
    const { signal, cancel } = withTimeout(undefined, Math.min(this.config.timeoutMs, 5_000));
    try {
      const response = await fetch(this.url('/api/tags'), { signal });
      if (!response.ok) return false;
      const json = (await response.json()) as OllamaTagsResponse;
      const names = (json.models ?? []).flatMap((model) => [model.name, model.model ?? '']);
      if (names.length === 0) return false;
      // Accept an exact pull, a tag-qualified model, or a base name match.
      return names.some(
        (name) =>
          name === this.config.model ||
          name.startsWith(`${this.config.model}:`) ||
          name.split(':')[0] === this.config.model.split(':')[0],
      );
    } catch {
      return false;
    } finally {
      cancel();
    }
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const { signal, cancel } = withTimeout(request.signal, this.config.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: this.config.model,
        messages: request.messages,
        stream: false,
        keep_alive: this.config.keepAlive,
        options: {
          temperature: request.temperature ?? this.config.temperature,
          num_ctx: this.config.numCtx,
          ...(request.maxTokens ? { num_predict: request.maxTokens } : {}),
        },
      };
      if (request.schema) body.format = request.schema;
      const response = await fetch(this.url('/api/chat'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        if (response.status === 404) {
          throw new ProviderUnavailableError(
            this.name,
            `Ollama model "${this.config.model}" is not installed. Run: ollama pull ${this.config.model}`,
          );
        }
        throw new Error(`Ollama returned HTTP ${response.status}: ${text.slice(0, 300)}`);
      }
      const json = (await response.json()) as OllamaChatResponse;
      if (json.error) throw new Error(`Ollama error: ${json.error}`);
      const text = json.message?.content ?? '';
      if (!text.trim()) throw new Error('Ollama returned an empty response');
      return {
        text,
        provider: this.name,
        model: json.model ?? this.config.model,
        latencyMs: Date.now() - started,
        usage: {
          promptTokens: json.prompt_eval_count,
          completionTokens: json.eval_count,
        },
      };
    } finally {
      cancel();
    }
  }
}
