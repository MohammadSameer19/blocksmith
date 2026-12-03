import type { LlmConfig } from '../config/schema.js';
import { AnthropicProvider } from './anthropic.js';
import { LlmChain } from './chain.js';
import { MockProvider } from './mock.js';
import { OllamaProvider } from './ollama.js';
import { OpenAiCompatProvider } from './openai.js';
import type { LlmProvider } from './types.js';

export * from './types.js';
export { AnthropicProvider } from './anthropic.js';
export { LlmChain, NoProviderAvailableError } from './chain.js';
export { MockProvider } from './mock.js';
export { OllamaProvider } from './ollama.js';
export { OpenAiCompatProvider } from './openai.js';

/** Build the configured provider chain. Unknown names are skipped defensively. */
export function buildLlmChain(config: LlmConfig): LlmChain {
  const providers: LlmProvider[] = [];
  const seen = new Set<string>();
  for (const name of config.chain) {
    if (seen.has(name)) continue;
    seen.add(name);
    switch (name) {
      case 'ollama':
        providers.push(new OllamaProvider(config.ollama));
        break;
      case 'openai_compat':
        providers.push(new OpenAiCompatProvider(config.openai_compat));
        break;
      case 'anthropic':
        providers.push(new AnthropicProvider(config.anthropic));
        break;
      case 'mock':
        providers.push(new MockProvider());
        break;
      default:
        break;
    }
  }
  return new LlmChain(providers);
}
