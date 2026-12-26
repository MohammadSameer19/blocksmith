import { existsSync } from 'node:fs';
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { createInterface } from 'node:readline';
import {
  clientVersion,
  detectServer,
  planConnection,
  translated,
  versionIssue,
} from './connection/compatibility.js';
import { ensureProxy } from './connection/viaproxy.js';
import { stringify } from 'yaml';
import { loadConfig, type DeepPartial } from './config/index.js';
import { defaultConfig, type BlockSmithConfig, type LlmConfig } from './config/schema.js';
import { buildLlmChain } from './llm/index.js';

export const localProfile = '.blocksmith/local.yaml';
const recommended = '1.20.4';
const paint = (code: number, s: string) =>
  process.stdout.isTTY && !('NO_COLOR' in process.env) ? '\x1b[' + code + 'm' + s + '\x1b[0m' : s;
const heading = (s: string) => console.log('\n  ' + paint(96, s) + '\n  ' + '─'.repeat(44));
const note = (s: string) => console.log('  ' + s);

export { versionIssue };
export async function diagnose(config: BlockSmithConfig): Promise<boolean> {
  const { host, port } = config.connection;
  heading('BLOCKSMITH  /  Connection checks');

  const chain = buildLlmChain(config.llm);
  const [status, health] = await Promise.all([
    detectServer(config.connection)
      .then((server) => ({ server }))
      .catch((err: Error) => ({ error: err.message })),
    chain.refreshAvailability(),
  ]);
  let accessible = false;
  if ('error' in status) {
    note(
      'Could not read Java status at ' +
        host +
        ':' +
        port +
        ' (' +
        status.error +
        '). Check the server and LAN port.',
    );
  } else {
    const { release, protocol } = status.server;
    note('Server        ' + host + ':' + port + '  Java ' + release + ' / ' + protocol);
    try {
      const plan = planConnection(config.connection, release);
      if (
        plan.transport !== 'viabackwards' &&
        translated.has(plan.server) &&
        plan.server !== release
      )
        throw new Error(
          'Expected ' + plan.server + ' but detected ' + release + '. Run setup again.',
        );
      note('Route         ' + plan.transport + ' / client ' + plan.client);
      if (plan.transport === 'viaproxy') {
        await ensureProxy();
        note('ViaProxy 3.5.1 verified. Starts on launch.');
      }
      accessible = true;
    } catch (error) {
      note((error as Error).message);
    }
  }
  for (const { provider, available } of health) {
    note(provider.padEnd(14) + (available ? 'available' : 'unavailable'));
    if (!available && provider === 'ollama')
      note('Start Ollama and pull ' + config.llm.ollama.model + '.');
    if (!available && provider === 'nvidia_nim')
      note('Check ' + config.llm.nvidia_nim.apiKeyEnv + ' and the NVIDIA model ID.');
  }
  const model = health.some((h) => h.available);
  if (!model && config.llm.fallbackToTemplates) note('Using built-in templates.');
  note('This checks Java status and provider availability. Login and OP require joining.');
  return accessible && (model || config.llm.fallbackToTemplates);
}

type Read = (prompt: string) => Promise<string>;
class Cancel extends Error {}
const namePattern = /^[A-Za-z0-9_]{1,16}$/;
const nameError = 'Use 1–16 letters, numbers or underscores.';
const models: LlmConfig['chain'][] = [
  ['ollama'],
  ['nvidia_nim', 'ollama'],
  ['nvidia_nim'],
  [],
  ['openai_compat'],
  ['anthropic'],
];

export async function configure(read: Read) {
  async function ask(
    label: string,
    initial = '',
    validate: (value: string) => string = (s: string) => (s ? '' : 'Enter a value.'),
  ) {
    for (;;) {
      const input = (
        await read('  ' + label + (initial ? ' [' + initial + ']' : '') + '  > ')
      ).trim();
      if (input === '/quit') throw new Cancel();
      const value = input || initial;
      const error =
        [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
        value.includes('${')
          ? 'Invalid input.'
          : validate(value);
      if (!error) return value;
      note(paint(33, error));
    }
  }
  async function choose(label: string, choices: string[], initial = 1) {
    note(label);
    choices.forEach((choice, i) => note('  ' + paint(36, String(i + 1)) + '   ' + choice));
    return Number(
      await ask('Choice', String(initial), (v) =>
        choices.some((_, i) => v === String(i + 1)) ? '' : 'Choose a listed number.',
      ),
    );
  }

  heading('01 / 05   Minecraft Java');
  const target = await choose('Where will you play?', [
    'Bundled Docker server  ·  localhost, Java 1.20.4',
    'Open to LAN  ·  official launcher',
    'Open to LAN  ·  TLauncher',
    'Dedicated server  ·  either launcher',
  ]);
  const bundled = target === 1;
  const lan = target === 2 || target === 3;
  if (lan) note('Enable cheats and Open to LAN first. Copy the port shown in chat.');
  if (bundled)
    note(
      'Start Docker Desktop and review the Minecraft EULA before running docker compose up -d --wait.',
    );
  const host = bundled
    ? '127.0.0.1'
    : await ask('Server host', '127.0.0.1', (v) =>
        isIP(v) || /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/i.test(v)
          ? ''
          : 'Use a host without a URL or port.',
      );
  const port = bundled
    ? 25565
    : Number(
        await ask('Server port', lan ? '' : '25565', (v) =>
          /^\d+$/.test(v) && +v >= 1 && +v <= 65535 ? '' : 'Enter a port from 1 to 65535.',
        ),
      );
  let version = recommended;
  if (!bundled) {
    const selected = await ask('Java release or auto to probe server', recommended, (v) =>
      v === 'auto' ? '' : versionIssue(v),
    );
    if (selected === 'auto') {
      try {
        version = (await detectServer({ host, port })).release;
        note('Detected Java ' + version);
      } catch {
        note('Server status unavailable. Enter the Java version manually.');
        version = await ask('Server version', '', versionIssue);
      }
    } else version = selected;
  }
  let transport: BlockSmithConfig['connection']['transport'] = 'direct';
  if (translated.has(version)) {
    note(
      'Java ' +
        version +
        ' needs translation. Bot blocks are limited to Java ' +
        clientVersion +
        '.',
    );
    transport =
      (await choose('Translation route', [
        'ViaProxy 3.5.1 on this PC  ·  Java 21+',
        'Server already runs ViaVersion + ViaBackwards',
      ])) === 1
        ? 'viaproxy'
        : 'viabackwards';
    if (transport === 'viaproxy')
      note(
        'Run pnpm run compat install before launch. Use this loopback proxy on a trusted PC only.',
      );
  }
  const localProxy = transport === 'viaproxy';
  if (version !== recommended)
    note('Experimental. BlockSmith is tested on 1.20.4. Never downgrade an existing save.');

  heading('02 / 05   Bot login');
  const offline =
    bundled ||
    (await choose(
      'Choose what the server accepts, regardless of launcher.',
      [
        'Microsoft  ·  separate account owning Java Edition',
        'Offline  ·  trusted offline-mode servers only',
      ],
      target === 3 ? 2 : 1,
    )) === 2;
  let proxyAccount = 0;
  if (!offline && localProxy) {
    note('Run pnpm run compat account and add the bot account in ViaProxy before launch.');
    proxyAccount = Number(
      await ask('ViaProxy account index (first = 0)', '0', (v) =>
        /^\d{1,4}$/.test(v) ? '' : 'Enter a non-negative account index.',
      ),
    );
  } else if (!offline)
    note('Sign in with the device code on first launch. Never type a password here.');
  else note('Offline names can be spoofed. Keep the server private.');
  const username = bundled
    ? 'BlockSmith'
    : offline || localProxy
      ? await ask('Bot in-game name', offline ? 'BlockSmith' : '', (v) =>
          namePattern.test(v) ? '' : nameError,
        )
      : await ask('Bot Microsoft account email', '', (v) =>
          /^[^\s@]+@[^\s@]+$/.test(v) ? '' : 'Enter the bot account email.',
        );

  heading('03 / 05   Build designer');
  const chain =
    models[
      (await choose('Hosted providers receive your prompts. Templates work offline.', [
        'Ollama  ·  local',
        'NVIDIA NIM, then Ollama',
        'NVIDIA NIM only',
        'Templates only  ·  no API key',
        'OpenAI-compatible',
        'Anthropic',
      ])) - 1
    ]!;
  const llm: DeepPartial<LlmConfig> = { chain };
  for (const provider of chain) {
    if (provider === 'mock') continue;
    const defaults = defaultConfig.llm[provider];
    if (provider === 'openai_compat') {
      const baseUrl = await ask('API base URL', defaults.baseUrl, (v) => {
        try {
          const url = new URL(v);
          if (
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash &&
            (url.protocol === 'https:' ||
              (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
          )
            return '';
        } catch {
          /* prompt again */
        }
        return 'Use HTTPS or local HTTP without credentials.';
      });
      llm.openai_compat = {
        baseUrl,
        apiKeyEnv:
          baseUrl === defaults.baseUrl
            ? defaultConfig.llm.openai_compat.apiKeyEnv
            : 'BLOCKSMITH_COMPAT_KEY',
      };
    }
    const model = await ask(provider + ' model', defaults.model);
    llm[provider] = { ...llm[provider], model };
    if ('apiKeyEnv' in defaults) {
      const key = provider === 'openai_compat' ? llm.openai_compat!.apiKeyEnv! : defaults.apiKeyEnv;
      note(
        key +
          (process.env[key]?.trim()
            ? ' is set.'
            : ' is missing. Set it in the shell before launching.'),
      );
    } else note('If needed, install Ollama and pull the selected model.');
  }

  heading('04 / 05   Player and building permissions');
  const player = await ask('Your Java player name', '', (v) =>
    !namePattern.test(v)
      ? nameError
      : v.toLowerCase() === username.toLowerCase()
        ? 'Choose a different name from the bot.'
        : '',
  );
  note('Only this player can issue requests and administer BlockSmith.');
  const terrain =
    (await choose('Site preparation', [
      'Keep terrain  ·  placed blocks can still overwrite existing blocks',
      'Flatten the building site',
    ])) === 1
      ? 'none'
      : 'flatten';
  const enabled =
    (await choose('Materials', [
      'Creative builds  ·  no material charge',
      'Survival accounting  ·  charge inventory outside creative',
    ])) === 2;
  const profile: DeepPartial<BlockSmithConfig> = {
    connection: {
      host,
      port,
      username,
      auth: offline ? 'offline' : 'microsoft',
      version: transport === 'direct' ? 'auto' : version,
      transport,
      proxyAccount,
    },
    minecraft: { version: transport === 'direct' ? version : clientVersion },
    chat: { allowlist: [player], ops: [player] },
    llm,
    build: { terrain },
    survival: { enabled },
  };
  const config = await loadConfig({ overrides: profile, env: {} });
  heading('05 / 05   Review');
  note('Server       ' + host + ':' + port + '  ·  Java ' + version);
  note('Route        ' + transport + '  ·  block data ' + config.minecraft.version);
  note(
    'Login        ' +
      (offline
        ? 'offline / ' + username
        : localProxy
          ? 'ViaProxy account ' + proxyAccount + ' / ' + username
          : 'Microsoft / device code'),
  );
  note('Player       ' + player);
  note('Designer     ' + [...chain, 'templates'].join(' → '));
  note('Terrain      ' + terrain + '  ·  inventory charges ' + (enabled ? 'on' : 'off'));
  note('Profile      ' + localProfile);
  return { config, profile, choose };
}

export async function setup(): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());
  const read: Read = async (prompt) => {
    process.stdout.write(prompt);
    const line = await lines.next();
    if (line.done) throw new Cancel();
    if (!process.stdin.isTTY) console.log();
    return line.value;
  };
  try {
    heading('BLOCKSMITH  /  Setup');
    note('Enter accepts a default. Type /quit to cancel.');
    for (;;) {
      const { config, profile, choose } = await configure(read);
      const exists = existsSync(localProfile);
      if (exists) note('Saving replaces the previous profile after making a backup.');
      const action = await choose('Next step', [
        'Save profile',
        'Save and check connection',
        'Save and start bot',
        'Start over',
        'Cancel',
      ]);
      if (action === 4) continue;
      if (action === 5) throw new Cancel();
      await mkdir('.blocksmith', { recursive: true });
      const yaml = stringify(profile);
      if (exists) {
        const backup = localProfile + '.' + Date.now() + '.bak';
        await copyFile(localProfile, backup);
        note('Backup saved to ' + backup);
        const temp = localProfile + '.' + process.pid + '.tmp';
        await writeFile(temp, yaml, { flag: 'wx', mode: 0o600 });
        await rename(temp, localProfile);
      } else await writeFile(localProfile, yaml, { flag: 'wx', mode: 0o600 });
      note(paint(32, 'Saved ' + localProfile));
      note('Check    pnpm run doctor');
      note('Launch   pnpm run play');
      note(
        'In game  /op ' +
          (config.connection.auth === 'offline' || config.connection.transport === 'viaproxy'
            ? config.connection.username
            : '<bot-player-name>') +
          '  ·  !help  ·  !build a cottage  ·  !confirm',
      );
      if (config.connection.transport === 'viaproxy') {
        note('Proxy    pnpm run compat install');
        if (config.connection.auth === 'microsoft') note('Account  pnpm run compat account');
      }
      if (action === 2) await diagnose(config);
      return action === 3;
    }
  } catch (error) {
    if (!(error instanceof Cancel)) throw error;
    note('Setup cancelled. No profile saved.');
    return false;
  } finally {
    rl.close();
  }
}
