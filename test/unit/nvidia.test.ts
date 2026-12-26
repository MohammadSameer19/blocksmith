import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig, redactConfig } from '../../src/config/index.js';
import { defaultConfig } from '../../src/config/schema.js';
import { buildLlmChain, NvidiaNimProvider } from '../../src/llm/index.js';

const nim = defaultConfig.llm.nvidia_nim;
const request = {
  messages: [{ role: 'user' as const, content: 'Return JSON' }],
  schema: { type: 'object' },
};
const catalog = () => Response.json({ data: [{ id: nim.model }] });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps Ollama local by default and skips hosted NIM without credentials', async () => {
  expect(defaultConfig.llm.chain).toEqual(['ollama']);
  vi.stubEnv('NVIDIA_API_KEY', undefined);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await new NvidiaNimProvider(nim).isAvailable()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('loads the NIM preset and sends authenticated structured completions', async () => {
  const { llm } = await loadConfig({ configPath: 'config/nvidia.yaml' });
  expect(llm.chain).toEqual(['nvidia_nim', 'ollama']);
  vi.stubEnv('NVIDIA_API_KEY', 'test-key');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  const chain = buildLlmChain({ ...llm, chain: ['nvidia_nim'] });
  const result = await chain.complete({ ...request, maxTokens: 100 });
  expect(fetch.mock.calls[0]?.[0]).toBe('https://integrate.api.nvidia.com/v1/models');
  const [url, options] = fetch.mock.calls[1]!;
  expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
  expect(options.headers.authorization).toBe('Bearer test-key');
  expect(JSON.parse(options.body)).toMatchObject({
    model: nim.model,
    messages: request.messages,
    max_tokens: 100,
    response_format: { type: 'json_object' },
    chat_template_kwargs: { enable_thinking: false },
  });
  expect(result).toMatchObject({
    provider: 'nvidia_nim',
    text: '{"ok":true}',
    usage: { promptTokens: 10, completionTokens: 5 },
  });
});

it('checks the model ID and redacts explicitly configured keys', async () => {
  const config = await loadConfig({
    overrides: { llm: { nvidia_nim: { apiKey: 'test-secret', model: 'missing' } } },
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(catalog()));
  expect(await new NvidiaNimProvider(config.llm.nvidia_nim).isAvailable()).toBe(false);
  expect(JSON.stringify(redactConfig(config))).not.toContain('test-secret');
});

it('falls back to Ollama on a rate-limited NIM request', async () => {
  vi.stubEnv('NVIDIA_API_KEY', 'test-key');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return catalog();
      if (url.endsWith('/api/tags'))
        return Response.json({ models: [{ name: defaultConfig.llm.ollama.model }] });
      if (url.endsWith('/chat/completions')) return new Response('rate limit', { status: 429 });
      if (url.endsWith('/api/chat')) return Response.json({ message: { content: '{}' } });
      throw new Error('Unexpected URL');
    }),
  );
  const chain = buildLlmChain({ ...defaultConfig.llm, chain: ['nvidia_nim', 'ollama'] });
  const result = await chain.complete(request);
  expect(result.provider).toBe('ollama');
  expect(result.attempts[0]?.error).toContain('429');
});
