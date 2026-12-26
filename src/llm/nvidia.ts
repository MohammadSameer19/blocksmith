import type { NvidiaNimConfig } from '../config/schema.js';
import { OpenAiCompatProvider } from './openai.js';
import type { LlmRequest } from './types.js';

export class NvidiaNimProvider extends OpenAiCompatProvider {
  override readonly name = 'nvidia_nim';
  private readonly maxTokens: number;

  constructor(config: NvidiaNimConfig) {
    super(config);
    this.maxTokens = config.maxTokens;
  }

  protected override async modelAvailable(response: Response): Promise<boolean> {
    const catalog = (await response.json()) as { data?: Array<{ id: string }> };
    return catalog.data?.some(({ id }) => id === this.model) ?? false;
  }

  protected override completionOptions(request: LlmRequest): Record<string, unknown> {
    return {
      max_tokens: Math.min(request.maxTokens ?? this.maxTokens, this.maxTokens),
      // Leave the short routing and critique budgets available for JSON output.
      ...(this.model === 'nvidia/nemotron-3-ultra-550b-a55b'
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
    };
  }
}
