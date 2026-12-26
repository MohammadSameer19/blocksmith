import type { OpenAiCompatConfig } from '../config/schema.js';
import {
  ProviderUnavailableError,
  withTimeout,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './types.js';

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string };
}

export function resolveApiKey(explicit: string | undefined, envName: string): string | undefined {
  if (explicit && explicit.trim()) return explicit.trim();
  const fromEnv = process.env[envName];
  return fromEnv && fromEnv.trim() ? fromEnv.trim() : undefined;
}

function isLocalHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1';
  } catch {
    return false;
  }
}

export class OpenAiCompatProvider implements LlmProvider {
  readonly name: string = 'openai_compat';
  readonly model: string;
  readonly capability: OpenAiCompatConfig['capability'];
  private readonly config: OpenAiCompatConfig;
  private readonly apiKey: string | undefined;

  constructor(config: OpenAiCompatConfig) {
    this.config = config;
    this.model = config.model;
    this.capability = config.capability;
    this.apiKey = resolveApiKey(config.apiKey, config.apiKeyEnv);
  }

  private url(path: string): string {
    return `${this.config.baseUrl.replace(/\/$/, '')}${path}`;
  }

  async isAvailable(): Promise<boolean> {
    if (!this.apiKey && !isLocalHost(this.config.baseUrl)) return false;
    const { signal, cancel } = withTimeout(undefined, 5_000);
    try {
      const response = await fetch(this.url('/models'), {
        headers: this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
        signal,
      });
      return response.ok && (await this.modelAvailable(response));
    } catch {
      return false;
    } finally {
      cancel();
    }
  }

  protected async modelAvailable(_response: Response): Promise<boolean> {
    return true;
  }

  protected completionOptions(request: LlmRequest): Record<string, unknown> {
    return request.maxTokens ? { max_tokens: request.maxTokens } : {};
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const { signal, cancel } = withTimeout(request.signal, this.config.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: this.config.model,
        messages: request.messages,
        temperature: request.temperature ?? this.config.temperature,
        ...this.completionOptions(request),
      };
      if (request.schema) {
        if (this.config.responseFormat === 'json_schema') {
          body.response_format = {
            type: 'json_schema',
            json_schema: {
              name: request.schemaName ?? 'blocksmith_output',
              schema: request.schema,
              strict: false,
            },
          };
        } else {
          body.response_format = { type: 'json_object' };
        }
      }
      const response = await fetch(this.url('/chat/completions'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal,
      });
      const rawText = await response.text();
      if (!response.ok) {
        let message = rawText.slice(0, 400);
        try {
          const json = JSON.parse(rawText) as ChatCompletionResponse;
          message = json.error?.message ?? message;
        } catch {
          /* keep raw */
        }
        throw new Error(`OpenAI-compatible endpoint returned HTTP ${response.status}: ${message}`);
      }
      const json = JSON.parse(rawText) as ChatCompletionResponse;
      const text = json.choices?.[0]?.message?.content ?? '';
      if (!text.trim()) throw new Error('OpenAI-compatible endpoint returned an empty response');
      return {
        text,
        provider: this.name,
        model: json.model ?? this.config.model,
        latencyMs: Date.now() - started,
        usage: {
          promptTokens: json.usage?.prompt_tokens,
          completionTokens: json.usage?.completion_tokens,
        },
      };
    } catch (error) {
      if (error instanceof ProviderUnavailableError) throw error;
      throw error;
    } finally {
      cancel();
    }
  }
}
