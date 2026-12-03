import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigError,
  loadConfig,
  mergeDeep,
  redactConfig,
  substituteEnv,
} from '../../src/config/index.js';
import { defaultConfig } from '../../src/config/schema.js';

const temporaryDirectories: string[] = [];

async function configFile(contents: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'blocksmith-config-'));
  temporaryDirectories.push(directory);
  const file = join(directory, 'config.yaml');
  await writeFile(file, contents, 'utf8');
  return file;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('loadConfig', () => {
  it('returns defaults when no file is given', async () => {
    const config = await loadConfig({ env: {} });
    expect(config.connection).toMatchObject({
      host: 'localhost',
      port: 25565,
      username: 'BlockSmith',
    });
    expect(config.llm.chain).toEqual(['ollama']);
    expect(config.build.maxBlocks).toBe(50_000);
    expect(config.survival.enabled).toBe(false);
  });

  it('merges a partial YAML file with defaults', async () => {
    const file = await configFile(
      [
        'connection:',
        '  host: 192.168.1.50',
        '  port: 25566',
        '  auth: microsoft',
        'chat:',
        '  prefix: "?"',
        '  allowlist: [alice, bob]',
      ].join('\n'),
    );
    const config = await loadConfig({ configPath: file, env: {} });
    expect(config.connection.host).toBe('192.168.1.50');
    expect(config.connection.port).toBe(25566);
    expect(config.connection.auth).toBe('microsoft');
    expect(config.chat.prefix).toBe('?');
    expect(config.chat.allowlist).toEqual(['alice', 'bob']);
    expect(config.build.commandsPerSecond).toBe(defaultConfig.build.commandsPerSecond);
  });

  it('expands environment variables with fallbacks', async () => {
    const file = await configFile(
      [
        'connection:',
        '  host: ${MC_HOST}',
        '  username: ${MC_USER:-Steve}',
        'llm:',
        '  openai_compat:',
        '    apiKey: ${OPENAI_API_KEY}',
      ].join('\n'),
    );
    const config = await loadConfig({
      configPath: file,
      env: { MC_HOST: 'example.local', OPENAI_API_KEY: 'sk-test' },
    });
    expect(config.connection.host).toBe('example.local');
    expect(config.connection.username).toBe('Steve');
    expect(config.llm.openai_compat.apiKey).toBe('sk-test');
  });

  it('rejects missing environment variables and unknown keys', async () => {
    const missing = await configFile('connection:\n  host: ${NOT_SET}\n');
    await expect(loadConfig({ configPath: missing, env: {} })).rejects.toThrow(/NOT_SET/);

    const unknown = await configFile('connection:\n  host: localhost\n  nonsense: true\n');
    await expect(loadConfig({ configPath: unknown, env: {} })).rejects.toBeInstanceOf(ConfigError);
    await expect(loadConfig({ configPath: unknown, env: {} })).rejects.toThrow(
      /Unknown configuration key "connection.nonsense"/,
    );

    const invalid = await configFile('connection:\n  port: 99999\n');
    await expect(loadConfig({ configPath: invalid, env: {} })).rejects.toMatchObject({
      name: 'ConfigError',
      code: 'CONFIG_INVALID',
    });
  });

  it('applies explicit overrides after file values', async () => {
    const file = await configFile('build:\n  maxBlocks: 1000\n');
    const config = await loadConfig({
      configPath: file,
      env: {},
      overrides: { build: { maxBlocks: 2500, allowFluids: true } },
    });
    expect(config.build.maxBlocks).toBe(2500);
    expect(config.build.allowFluids).toBe(true);
  });
});

describe('configuration helpers', () => {
  it('substitutes nested env values', () => {
    expect(substituteEnv({ a: ['${X}', { b: '${Y:-fallback}' }] }, { X: 'one' })).toEqual({
      a: ['one', { b: 'fallback' }],
    });
  });

  it('replaces arrays instead of merging them', () => {
    expect(mergeDeep({ list: [1, 2, 3], keep: true }, { list: [9] })).toEqual({
      list: [9],
      keep: true,
    });
  });

  it('redacts API keys for logging', () => {
    const config = structuredClone(defaultConfig);
    config.llm.openai_compat.apiKey = 'sk-secret';
    config.llm.anthropic.apiKey = 'anthropic-secret';
    const redacted = redactConfig(config);
    const llm = redacted.llm as Record<string, Record<string, unknown>>;
    expect(llm.openai_compat?.apiKey).toBe('<redacted>');
    expect(llm.anthropic?.apiKey).toBe('<redacted>');
    expect(config.llm.openai_compat.apiKey).toBe('sk-secret');
  });
});
