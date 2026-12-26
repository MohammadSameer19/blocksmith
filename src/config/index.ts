import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import { defaultConfig, ConfigSchema, type BlockSmithConfig } from './schema.js';
import { BlockSmithError } from '../util/errors.js';

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface LoadConfigOptions {
  configPath?: string;
  overrides?: DeepPartial<BlockSmithConfig>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export class ConfigError extends BlockSmithError {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super('CONFIG_INVALID', message);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<BlockSmithConfig> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const configPath = options.configPath ?? env.BLOCKSMITH_CONFIG;

  let fileConfig: unknown = {};
  if (configPath) {
    const absolute = isAbsolute(configPath) ? configPath : resolve(cwd, configPath);
    try {
      const text = await readFile(absolute, 'utf8');
      fileConfig = parseYaml(text) ?? {};
    } catch (error) {
      throw new ConfigError(
        `Could not read config file ${absolute}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const expanded = substituteEnv(fileConfig, env);
  if (expanded && typeof expanded === 'object' && !Array.isArray(expanded)) {
    rejectUnknownKeys(defaultConfig, expanded, '');
  }
  const merged = mergeDeep(defaultConfig, expanded as DeepPartial<BlockSmithConfig>);
  const withOverrides = mergeDeep(merged, options.overrides ?? {});

  const parsed = ConfigSchema.safeParse(withOverrides);
  if (!parsed.success) {
    throw new ConfigError(
      'Invalid BlockSmith configuration',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`),
    );
  }
  return parsed.data;
}

export function mergeDeep<T>(base: T, override: DeepPartial<T> | undefined): T {
  if (!override) return base;
  if (Array.isArray(base) || Array.isArray(override)) {
    return (override ?? base) as T;
  }
  if (
    typeof base === 'object' &&
    base !== null &&
    typeof override === 'object' &&
    override !== null
  ) {
    const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
      if (value === undefined) continue;
      const existing = result[key];
      result[key] =
        existing &&
        typeof existing === 'object' &&
        !Array.isArray(existing) &&
        value &&
        typeof value === 'object'
          ? mergeDeep(existing, value as never)
          : value;
    }
    return result as T;
  }
  return override as T;
}

const OPTIONAL_KEYS = new Set([
  'llm.openai_compat.apiKey',
  'llm.nvidia_nim.apiKey',
  'llm.anthropic.apiKey',
]);

function rejectUnknownKeys(schemaValue: unknown, inputValue: unknown, path: string): void {
  if (
    !schemaValue ||
    typeof schemaValue !== 'object' ||
    Array.isArray(schemaValue) ||
    !inputValue ||
    typeof inputValue !== 'object' ||
    Array.isArray(inputValue)
  ) {
    return;
  }
  const allowed = new Set(Object.keys(schemaValue as Record<string, unknown>));
  for (const key of Object.keys(inputValue as Record<string, unknown>)) {
    const where = path ? `${path}.${key}` : key;
    if (!allowed.has(key) && !OPTIONAL_KEYS.has(where)) {
      throw new ConfigError(`Unknown configuration key "${where}"`);
    }
  }
  for (const key of Object.keys(inputValue as Record<string, unknown>)) {
    rejectUnknownKeys(
      (schemaValue as Record<string, unknown>)[key],
      (inputValue as Record<string, unknown>)[key],
      path ? `${path}.${key}` : key,
    );
  }
}

const ENV_PATTERN = /\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g;

export function substituteEnv(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === 'string') {
    return value.replace(ENV_PATTERN, (_match, name: string, fallback: string | undefined) => {
      const resolved = env[name];
      if (resolved !== undefined) return resolved;
      if (fallback !== undefined) return fallback;
      throw new ConfigError(
        `Environment variable ${name} is required by the config but is not set`,
      );
    });
  }
  if (Array.isArray(value)) return value.map((entry) => substituteEnv(entry, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
        key,
        substituteEnv(nested, env),
      ]),
    );
  }
  return value;
}

export function redactConfig(config: BlockSmithConfig): Record<string, unknown> {
  const clone = structuredClone(config) as unknown as Record<string, unknown>;
  const llm = clone.llm as Record<string, any>;
  for (const provider of ['openai_compat', 'nvidia_nim', 'anthropic']) {
    if (llm?.[provider]?.apiKey) llm[provider].apiKey = '<redacted>';
  }
  return clone;
}

export function formatConfigIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`);
}
