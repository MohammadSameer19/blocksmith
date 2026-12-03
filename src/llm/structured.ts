import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { jsonrepair } from 'jsonrepair';
import { LLMStructuredError } from '../util/errors.js';
import type { LlmChain } from './chain.js';
import type { LlmMessage, LlmResponse } from './types.js';

const jsonSchemaCache = new WeakMap<object, Record<string, unknown>>();

export interface StructuredGenerationOptions<T> {
  chain: LlmChain;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  schemaName?: string;
  system: string;
  user: string;
  maxRetries?: number;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, errors: string[], raw: string) => void;
}

export interface StructuredGeneration<T> {
  data: T;
  response: LlmResponse;
  attempts: number;
  repaired: boolean;
  rawOutputs: string[];
}

export function schemaToJsonSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
  const cached = jsonSchemaCache.get(schema);
  if (cached) return cached;
  // zod-to-json-schema cannot inline recursive schemas (the Op tree uses
  // z.lazy) and warns for every visit. The warning is expected and would bury
  // CLI output, so suppress just that message while converting.
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('Recursive reference detected')) return;
    originalWarn(...args);
  };
  try {
    const json = zodToJsonSchema(schema, {
      target: 'jsonSchema7',
      $refStrategy: 'none',
    }) as Record<string, unknown>;
    delete json.$schema;
    jsonSchemaCache.set(schema, json);
    return json;
  } finally {
    console.warn = originalWarn;
  }
}

/** Extract the first balanced JSON object or array from a chatty model response. */
export function extractJson(text: string): string {
  const trimmed = text.trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = (fence?.[1] ?? trimmed).trim();
  const startObject = candidate.indexOf('{');
  const startArray = candidate.indexOf('[');
  let start = -1;
  if (startObject === -1) start = startArray;
  else if (startArray === -1) start = startObject;
  else start = Math.min(startObject, startArray);
  if (start === -1) return candidate;
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < candidate.length; index++) {
    const char = candidate[index] as string;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === open) depth++;
    else if (char === close) {
      depth--;
      if (depth === 0) return candidate.slice(start, index + 1);
    }
  }
  return candidate.slice(start);
}

export function parseJsonLoose(text: string): { value: unknown; repaired: boolean } {
  const extracted = extractJson(text);
  try {
    return { value: JSON.parse(extracted), repaired: false };
  } catch {
    try {
      return { value: JSON.parse(jsonrepair(extracted)), repaired: true };
    } catch (error) {
      throw new Error(
        `Could not parse JSON output: ${error instanceof Error ? error.message : String(error)}. Raw: ${text.slice(0, 300)}`,
      );
    }
  }
}

export async function generateStructured<T>(
  options: StructuredGenerationOptions<T>,
): Promise<StructuredGeneration<T>> {
  const jsonSchema = schemaToJsonSchema(options.schema as z.ZodType<unknown>);
  const messages: LlmMessage[] = [
    { role: 'system', content: options.system },
    { role: 'user', content: options.user },
  ];
  const retries = options.maxRetries ?? 2;
  const rawOutputs: string[] = [];
  let lastErrors: string[] = [];
  let lastRaw = '';
  let repaired = false;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const response = await options.chain.complete({
      messages,
      schema: jsonSchema,
      schemaName: options.schemaName,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      signal: options.signal,
    });
    rawOutputs.push(response.text);
    lastRaw = response.text;
    try {
      const parsed = parseJsonLoose(response.text);
      repaired = repaired || parsed.repaired;
      const validated = options.schema.safeParse(parsed.value);
      if (validated.success) {
        return {
          data: validated.data,
          response,
          attempts: attempt + 1,
          repaired,
          rawOutputs,
        };
      }
      lastErrors = validated.error.issues.map(
        (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`,
      );
    } catch (error) {
      lastErrors = [error instanceof Error ? error.message : String(error)];
    }
    if (attempt < retries) {
      options.onRetry?.(attempt + 1, lastErrors, response.text);
      messages.push({ role: 'assistant', content: response.text });
      messages.push({
        role: 'user',
        content: `That response was invalid. Problems:\n${lastErrors
          .slice(0, 12)
          .map((line) => `- ${line}`)
          .join('\n')}\nReturn only corrected JSON that satisfies the schema. Do not explain.`,
      });
    }
  }
  throw new LLMStructuredError(
    `LLM failed to produce valid structured output after ${retries + 1} attempt(s): ${lastErrors
      .slice(0, 4)
      .join('; ')}`,
    lastRaw,
    lastErrors,
  );
}
