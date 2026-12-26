import { createRequire } from 'node:module';
import {
  clientVersion,
  detectServer,
  planConnection,
  translated,
} from './connection/compatibility.js';
import { accountSetup, ensureProxy } from './connection/viaproxy.js';
import type { BlockSmithConfig } from './config/schema.js';

export async function prepareConnection(config: BlockSmithConfig) {
  const c = config.connection;
  const detected = c.version === 'auto' ? await detectServer(c) : undefined;
  const plan = planConnection(c, detected?.release);
  c.version = plan.server;
  config.minecraft.version = plan.client;
  return config;
}

export async function compatibilityCommand(args: string[], config: BlockSmithConfig) {
  const cmd = args[0] ?? 'list';
  if (cmd === 'install') {
    await ensureProxy(true);
    console.log(
      'Verified ViaProxy 3.5.1 in .blocksmith/viaproxy. For Microsoft login run pnpm run compat account.',
    );
    return;
  }
  if (cmd === 'account') return accountSetup();
  if (cmd === 'detect') {
    const result = await detectServer(config.connection);
    console.log('Server Java ' + result.release + ' (protocol ' + result.protocol + ')');
    console.log(
      translated.has(result.release)
        ? 'Use ViaProxy or server-side ViaBackwards with client ' + clientVersion + '.'
        : 'Direct Mineflayer connection available.',
    );
    return;
  }
  if (cmd !== 'list' && cmd !== 'updates')
    throw new Error('Use compat [list|detect|install|account|updates]');
  const require = createRequire(import.meta.url);
  console.log('BLOCKSMITH  /  Java compatibility');
  for (const pkg of ['mineflayer', 'minecraft-data', 'minecraft-protocol']) {
    let message = pkg.padEnd(21) + require(pkg + '/package.json').version;
    if (cmd === 'updates') {
      const response = await fetch('https://registry.npmjs.org/' + pkg + '/latest', {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error('npm registry returned ' + response.status);
      message += '   latest ' + ((await response.json()) as { version: string }).version;
    }
    console.log(message);
  }
  console.log('Direct client through ' + clientVersion + '  ·  recommended 1.20.4');
  for (const [version, id] of translated)
    console.log(
      'Java ' +
        version.padEnd(7) +
        '  ' +
        id +
        '  ViaProxy 3.5.1 / ViaBackwards → ' +
        clientVersion +
        ' client',
    );
  console.log('Use compat detect --host <host> --port <port> to probe a server.');
  console.log('Use compat install for local translation, compat account for Microsoft login.');
}
