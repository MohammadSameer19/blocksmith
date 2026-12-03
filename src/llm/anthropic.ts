import type { AnthropicConfig } from '../config/schema.js';
import { resolveApiKey } from './openai.js';
import {
  ProviderUnavailableError,
  withTimeout,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './types.js';

interface AnthropicResponse {
  model?: string;
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { message?: string; type?: string };
}

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  readonly model: string;
  readonly capability: AnthropicConfig['capability'];
  private readonly config: AnthropicConfig;
  private readonly apiKey: string | undefined;

  constructor(config: AnthropicConfig) {
    this.config = config;
    this.model = config.model;
    this.capability = config.capability;
    this.apiKey = resolveApiKey(config.apiKey, config.apiKeyEnv);
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.apiKey);
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    if (!this.apiKey) {
      throw new ProviderUnavailableError(
        this.name,
        `Anthropic API key is not set (looked for ${this.config.apiKeyEnv})`,
      );
    }
    const started = Date.now();
    const { signal, cancel } = withTimeout(request.signal, this.config.timeoutMs);
    try {
      const systemMessages = request.messages.filter((message) => message.role === 'system');
      const conversation = request.messages.filter((message) => message.role !== 'system');
      let system = systemMessages.map((message) => message.content).join('\n\n');
      if (request.schema) {
        system += `\n\nRespond with a single JSON object only, matching this JSON Schema:\n${JSON.stringify(request.schema)}`;
      }
      const body: Record<string, unknown> = {
        model: this.config.model,
        max_tokens: request.maxTokens ?? this.config.maxTokens,
        temperature: request.temperature ?? this.config.temperature,
        messages: conversation,
        ...(system ? { system } : {}),
      };
      const response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal,
      });
      const rawText = await response.text();
      if (!response.ok) {
        let message = rawText.slice(0, 400);
        try {
          const json = JSON.parse(rawText) as AnthropicResponse;
          message = json.error?.message ?? message;
        } catch {
          /* keep raw */
        }
        throw new Error(`Anthropic returned HTTP ${response.status}: ${message}`);
      }
      const json = JSON.parse(rawText) as AnthropicResponse;
      const text = (json.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('');
      if (!text.trim()) throw new Error('Anthropic returned an empty response');
      return {
        text,
        provider: this.name,
        model: json.model ?? this.config.model,
        latencyMs: Date.now() - started,
        usage: {
          promptTokens: json.usage?.input_tokens,
          completionTokens: json.usage?.output_tokens,
        },
      };
    } finally {
      cancel();
    }
  }
}
