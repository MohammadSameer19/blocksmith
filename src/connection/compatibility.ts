import minecraftData from 'minecraft-data';
import mineflayer from 'mineflayer';
import protocol from 'minecraft-protocol';
import type { ConnectionConfig } from '../config/schema.js';

export const translated = new Map([
  ['26.2', 776],
  ['26.3', 777],
  ['26.4', 778],
  ['26.4.1', 779],
]);
export const clientVersion = '26.1';

export function nativeVersion(version: string): string | undefined {
  if (!/^\d+\.\d+(\.\d+)?$/.test(version)) return;
  const data = minecraftData(version);
  const canonical = data?.version.minecraftVersion;
  return canonical && data?.protocol && mineflayer.testedVersions.includes(canonical)
    ? canonical
    : undefined;
}

export function versionIssue(version: string): string {
  if (!/^\d+\.\d+(\.\d+)?$/.test(version)) return 'Enter the Java server release, e.g. 1.20.4.';
  if (translated.has(version) || nativeVersion(version)) return '';
  return 'No tested Mineflayer or ViaProxy mapping for ' + version + '. Use a listed release.';
}

export async function detectServer({ host, port }: Pick<ConnectionConfig, 'host' | 'port'>) {
  const result = await protocol.ping({
    host,
    port,
    version: clientVersion,
    closeTimeout: 5000,
    noPongTimeout: 1500,
  });
  if (typeof result.version !== 'object')
    throw new Error('Expected a modern Minecraft Java status response.');
  const id = result.version.protocol;
  const release =
    [...translated].find(([, n]) => n === id)?.[0] ??
    mineflayer.testedVersions.find(
      (v) => minecraftData.versionsByMinecraftVersion.pc[v]?.version === id,
    );
  if (!release) throw new Error('Unrecognized Java protocol ' + id + '. Run pnpm run compat.');
  return { release, protocol: id };
}

export function planConnection(c: ConnectionConfig, detected?: string) {
  const server = c.version === 'auto' ? detected : c.version;
  if (!server)
    throw new Error('Enter a server version or enable server status for automatic detection.');
  const issue = versionIssue(server);
  if (issue) throw new Error(issue);
  if (!translated.has(server)) {
    if (c.transport !== 'direct') throw new Error('Use direct transport for Java ' + server);
    return { server, client: nativeVersion(server)!, transport: c.transport };
  }
  if (c.transport === 'direct')
    throw new Error(
      'Java ' +
        server +
        ' needs ViaProxy or server-side ViaBackwards. Run node setup.mjs to select translation.',
    );
  if (c.transport === 'viaproxy') {
    if (!/^[A-Za-z0-9_]{1,16}$/.test(c.username))
      throw new Error('ViaProxy requires the in-game bot name, not an email.');
    if (c.port === c.proxyPort && ['localhost', '127.0.0.1', '::1'].includes(c.host))
      throw new Error('Proxy port must differ from the local game port.');
  }
  return { server, client: clientVersion, transport: c.transport };
}

export function serverCommand(command: string, version: string) {
  if (!/^(?:1\.21\.11|26\.)/.test(version)) return command;
  return command
    .replace(/^(\/?gamerule )sendCommandFeedback\b/, '$1minecraft:send_command_feedback')
    .replace(/^(\/?gamerule )logAdminCommands\b/, '$1minecraft:log_admin_commands');
}
