import { expect, it } from 'vitest';
import { defaultConfig } from '../../src/config/schema.js';
import { planConnection, serverCommand, translated } from '../../src/connection/compatibility.js';
import { proxyArgs } from '../../src/connection/viaproxy.js';
import { parseGameruleValue } from '../../src/executor/gamerules.js';
import { prepareConnection } from '../../src/compat.js';

it('rejects unknown protocols, unsupported direct connections and an email as an offline proxy name', () => {
  expect(() => planConnection(defaultConfig.connection, '99.1')).toThrow('mapping');
  expect(() => planConnection(defaultConfig.connection, '26.4.1')).toThrow('ViaProxy');
  expect(() =>
    planConnection(
      { ...defaultConfig.connection, transport: 'viaproxy', username: 'bot@example.org' },
      '26.2',
    ),
  ).toThrow('in-game');
  expect(() =>
    planConnection({ ...defaultConfig.connection, transport: 'viaproxy', port: 25568 }, '26.2'),
  ).toThrow('differ');
});

it('keeps the bot protocol and translation backend distinct', async () => {
  for (const server of translated.keys()) {
    const config = structuredClone(defaultConfig);
    Object.assign(config.connection, {
      version: server,
      transport: 'viaproxy',
      auth: 'microsoft',
      proxyAccount: 3,
    });
    await prepareConnection(config);
    expect(config.connection.version).toBe(server);
    expect(config.minecraft.version).toBe('26.1');
    const args = proxyArgs(config.connection, server);
    expect(args).toContain('127.0.0.1:25568');
    expect(args.slice(-4)).toEqual(['--auth-method', 'account', '--minecraft-account-index', '3']);
    expect(proxyArgs({ ...config.connection, auth: 'offline' }, server).at(-1)).toBe('none');
  }
});

it('uses the server gamerule syntax for probing, guard and recovery', () => {
  expect(serverCommand('gamerule sendCommandFeedback', '1.20.4')).toBe(
    'gamerule sendCommandFeedback',
  );
  expect(serverCommand('/gamerule sendCommandFeedback false', '26.4.1')).toBe(
    '/gamerule minecraft:send_command_feedback false',
  );
  expect(serverCommand('gamerule logAdminCommands true', '26.2')).toBe(
    'gamerule minecraft:log_admin_commands true',
  );
  expect(
    parseGameruleValue('Gamerule minecraft:send_command_feedback is currently set to: false'),
  ).toBe(false);
});
