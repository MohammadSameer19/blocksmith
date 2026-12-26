import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configure, versionIssue } from '../../src/setup.js';
import { loadConfig } from '../../src/config/index.js';
import { parse, stringify } from 'yaml';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function wizard(...answers: string[]) {
  const result = await configure(async (prompt) => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error('Unexpected question ' + prompt);
    return answer;
  });
  expect(answers).toHaveLength(0);
  const yaml = stringify(result.profile);
  const loaded = await loadConfig({ overrides: parse(yaml), env: {} });
  expect(loaded).toEqual(result.config);
  return loaded;
}

it('checks the Java release against the installed libraries', () => {
  expect(versionIssue('1.20.4')).toBe('');
  expect(versionIssue('26.1.2')).toBe('');
  expect(versionIssue('26.4.1')).toBe('');
  expect(versionIssue('latest')).toContain('Java');
});

it('restricts Docker builds to the player and allows offline templates', async () => {
  const config = await wizard('', '4', 'BlockSmith', 'Alex', '', '');
  expect(config.connection).toMatchObject({ host: '127.0.0.1', port: 25565, auth: 'offline' });
  expect(config.chat).toMatchObject({ allowlist: ['Alex'], ops: ['Alex'] });
  expect(config.llm.chain).toEqual([]);
  expect(config.build.terrain).toBe('none');
});

it('reprompts for invalid LAN settings and keeps NVIDIA secrets out of the profile', async () => {
  vi.stubEnv('NVIDIA_API_KEY', 'fake-test-key');
  const config = await wizard(
    '3',
    '',
    '0',
    '65536',
    '51234',
    '99.9',
    '1.20.4',
    '',
    '',
    '2',
    '',
    '',
    'Steve',
    '2',
    '2',
  );
  expect(config.connection).toMatchObject({ port: 51234, auth: 'offline', version: 'auto' });
  expect(config.llm.chain).toEqual(['nvidia_nim', 'ollama']);
  expect(JSON.stringify(config)).not.toContain('fake-test-key');
  expect(config.survival.enabled).toBe(true);
  expect(config.build.terrain).toBe('flatten');
});

it('uses Microsoft login by default on official LAN and validates the account', async () => {
  const config = await wizard(
    '2',
    '',
    '43210',
    '',
    '',
    'no-email',
    'bot@example.org',
    '1',
    'local-model',
    'Alex',
    '',
    '',
  );
  expect(config.connection).toMatchObject({ auth: 'microsoft', username: 'bot@example.org' });
  expect(config.llm.ollama.model).toBe('local-model');
});

it('isolates custom endpoint credentials from the OpenAI key', async () => {
  const config = await wizard(
    '4',
    'play.example.org',
    '',
    '',
    '2',
    '',
    '5',
    'https://example.org/v1',
    'my-model',
    'Alex',
    '',
    '',
  );
  expect(config.llm.openai_compat.apiKeyEnv).toBe('BLOCKSMITH_COMPAT_KEY');
});

it.each(['26.2', '26.3', '26.4', '26.4.1'])(
  'configures official and TLauncher LAN for %s',
  async (version) => {
    const official = await wizard(
      '2',
      '',
      '50231',
      version,
      '1',
      '1',
      '2',
      'Builder',
      '4',
      'Alex',
      '',
      '',
    );
    expect(official.connection).toMatchObject({
      version,
      transport: 'viaproxy',
      auth: 'microsoft',
      proxyAccount: 2,
      username: 'Builder',
    });
    const offline = await wizard('3', '', '50232', version, '1', '2', '', '4', 'Alex', '', '');
    expect(offline.connection).toMatchObject({ version, transport: 'viaproxy', auth: 'offline' });
    expect(offline.minecraft.version).toBe('26.1');
    expect(official.minecraft.version).toBe('26.1');
  },
);

it('keeps direct Microsoft login with server-side translation', async () => {
  const config = await wizard(
    '4',
    'mc.example.net',
    '',
    '26.4.1',
    '2',
    '1',
    'bot@example.org',
    '4',
    'Alex',
    '',
    '',
  );
  expect(config.connection).toMatchObject({
    transport: 'viabackwards',
    auth: 'microsoft',
    username: 'bot@example.org',
  });
});
