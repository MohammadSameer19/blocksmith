import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LlmChain, NoProviderAvailableError } from '../../src/llm/chain.js';
import { MockProvider } from '../../src/llm/mock.js';
import { generateStructured, parseJsonLoose } from '../../src/llm/structured.js';
import { LLMStructuredError } from '../../src/util/errors.js';

const Schema = z.object({
  name: z.string(),
  count: z.number().int(),
});

describe('parseJsonLoose', () => {
  it('extracts fenced JSON and repairs trailing commas', () => {
    const result = parseJsonLoose('Here you go:\n```json\n{"name":"tower","count":3,}\n```\nEnjoy');
    expect(result.value).toEqual({ name: 'tower', count: 3 });
    expect(result.repaired).toBe(true);
  });

  it('handles braces inside strings', () => {
    const result = parseJsonLoose('prefix {"text":"a } brace","nested":{"ok":true}} suffix');
    expect(result.value).toEqual({ text: 'a } brace', nested: { ok: true } });
    expect(result.repaired).toBe(false);
  });

  it('supports arrays', () => {
    expect(parseJsonLoose('[1,2,3]').value).toEqual([1, 2, 3]);
  });
});

describe('LlmChain', () => {
  it('skips unavailable providers and remembers health', async () => {
    const offline = new MockProvider({ name: 'offline', available: false });
    const online = new MockProvider({ name: 'online', responses: ['hello'] });
    const chain = new LlmChain([offline, online]);

    expect((await chain.available()).map((provider) => provider.name)).toEqual(['online']);
    const result = await chain.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(result.text).toBe('hello');
    expect(result.provider).toBe('online');
    expect(result.attempts).toEqual([
      { provider: 'offline', ok: false, ms: 0, error: 'unavailable' },
      { provider: 'online', ok: true, ms: expect.any(Number) },
    ]);
    expect(offline.calls).toEqual([]);
  });

  it('falls through when a provider throws', async () => {
    const broken = new MockProvider({
      name: 'broken',
      responder: () => {
        throw new Error('HTTP 500');
      },
    });
    const working = new MockProvider({ name: 'working', responses: ['{"ok":true}'] });
    const result = await new LlmChain([broken, working]).complete({
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(result.provider).toBe('working');
    expect(result.attempts[0]).toMatchObject({ provider: 'broken', ok: false, error: 'HTTP 500' });
  });

  it('throws when no provider succeeds', async () => {
    const chain = new LlmChain([new MockProvider({ name: 'down', available: false })]);
    await expect(chain.complete({ messages: [] })).rejects.toBeInstanceOf(NoProviderAvailableError);
    await expect(chain.complete({ messages: [] })).rejects.toThrow(/No LLM provider succeeded/);
  });
});

describe('generateStructured', () => {
  it('accepts valid JSON from a provider', async () => {
    const provider = new MockProvider({ responses: ['{"name":"tower","count":3}'] });
    const result = await generateStructured({
      chain: new LlmChain([provider]),
      schema: Schema,
      system: 'design',
      user: 'a tower',
    });
    expect(result.data).toEqual({ name: 'tower', count: 3 });
    expect(result.attempts).toBe(1);
    expect(result.repaired).toBe(false);
    expect(provider.calls[0]?.schema).toMatchObject({
      type: 'object',
      properties: { name: { type: 'string' }, count: { type: 'integer' } },
    });
  });

  it('repairs slightly malformed JSON', async () => {
    const provider = new MockProvider({
      responses: ['```json\n{"name":"tower","count":3,}\n```'],
    });
    const result = await generateStructured({
      chain: new LlmChain([provider]),
      schema: Schema,
      system: 'design',
      user: 'a tower',
    });
    expect(result.data).toEqual({ name: 'tower', count: 3 });
    expect(result.repaired).toBe(true);
  });

  it('re-prompts with validation errors and succeeds on retry', async () => {
    const provider = new MockProvider({
      responses: ['{"name": 7, "count": "many"}', '{"name":"tower","count":3}'],
    });
    const retries: Array<{ attempt: number; errors: string[] }> = [];
    const result = await generateStructured({
      chain: new LlmChain([provider]),
      schema: Schema,
      system: 'design',
      user: 'a tower',
      maxRetries: 1,
      onRetry: (attempt, errors) => retries.push({ attempt, errors }),
    });
    expect(result.data).toEqual({ name: 'tower', count: 3 });
    expect(result.attempts).toBe(2);
    expect(retries).toHaveLength(1);
    expect(retries[0]?.errors.join(' ')).toMatch(/name|count/);
    expect(provider.calls).toHaveLength(2);
    const retryMessages = provider.calls[1]!.messages;
    expect(retryMessages).toHaveLength(4);
    expect(retryMessages[2]).toMatchObject({ role: 'assistant' });
    expect(retryMessages[3]?.content).toMatch(/invalid/i);
  });

  it('throws after exhausting retries', async () => {
    const provider = new MockProvider({ responses: ['not json', 'still not json'] });
    await expect(
      generateStructured({
        chain: new LlmChain([provider]),
        schema: Schema,
        system: 'design',
        user: 'a tower',
        maxRetries: 1,
      }),
    ).rejects.toBeInstanceOf(LLMStructuredError);
  });
});
