import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createBot } from 'mineflayer';
import { parseArgs } from '../../src/index.js';
import { createRuntime } from '../../src/app.js';
import { defaultConfig } from '../../src/config/schema.js';
import { MineflayerGateway } from '../../src/connection/gateway.js';
import { Architect } from '../../src/agents/architect.js';
import { AuditLogger } from '../../src/safety/audit.js';

vi.mock('mineflayer', () => ({ createBot: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('rejoins after a disconnect and stops retrying on shutdown', async () => {
  vi.useFakeTimers();
  const gateway = new MineflayerGateway({ connection: defaultConfig.connection });
  const joined = vi.fn();
  gateway.onJoin(joined);
  const bots = [0, 1].map(() => {
    const bot = Object.assign(new EventEmitter(), {
      username: 'BlockSmith',
      waitForChunksToLoad: vi.fn(),
      end: vi.fn(),
    });
    vi.mocked(createBot).mockImplementationOnce(() => {
      void Promise.resolve().then(() => bot.emit('spawn'));
      return bot as unknown as ReturnType<typeof createBot>;
    });
    return bot;
  });
  await gateway.start();
  bots[0]!.emit('end');
  await vi.advanceTimersByTimeAsync(5000);
  expect(joined).toHaveBeenLastCalledWith({ username: 'BlockSmith', reconnect: true });
  bots[1]!.emit('end');
  await gateway.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('accepts pnpm LAN overrides and subcommands with or without the separator', () => {
  for (const prefix of [[], ['--']]) {
    expect(parseArgs([...prefix, '--host', '127.0.0.1', '--port', '54321'])).toMatchObject({
      host: '127.0.0.1',
      port: 54321,
    });
    expect(parseArgs([...prefix, 'model', '-c', 'local.yaml'])).toMatchObject({
      command: 'model',
      config: 'local.yaml',
    });
  }
  expect(() => parseArgs(['--', '--typo'])).toThrow('Unknown option');
});

it('uses the spawned profile for OP instructions and retries after an OP grant', async () => {
  const bot = Object.assign(new EventEmitter(), {
    username: 'Builder',
    waitForChunksToLoad: vi.fn(),
    end: vi.fn(),
  });
  vi.mocked(createBot).mockReturnValueOnce(bot as unknown as ReturnType<typeof createBot>);
  const gateway = new MineflayerGateway({
    connection: { ...defaultConfig.connection, auth: 'microsoft', username: 'login@example.org' },
  });
  const started = gateway.start();
  bot.emit('spawn');
  await started;
  const tell = vi.spyOn(gateway, 'tell').mockResolvedValue();
  vi.spyOn(gateway, 'run')
    .mockResolvedValueOnce({
      ok: false,
      raw: ['Unknown or incomplete command'],
      command: '',
      elapsedMs: 1,
    })
    .mockResolvedValueOnce({
      ok: false,
      raw: ['Unknown or incomplete command'],
      command: '',
      elapsedMs: 1,
    })
    .mockResolvedValueOnce({
      ok: true,
      raw: ['Gamerule sendCommandFeedback is currently set to: true'],
      command: '',
      elapsedMs: 1,
    });
  expect(await gateway.probeOp()).toBe(false);
  const { orchestrator } = createRuntime({ config: defaultConfig, gateway });
  vi.spyOn(AuditLogger.prototype, 'append').mockResolvedValue();
  const generate = vi
    .spyOn(Architect.prototype, 'generate')
    .mockRejectedValue(new Error('test stop'));
  const event = { player: 'Alex', message: '!build a cottage' };
  await orchestrator.handleChat(event);
  expect(tell).toHaveBeenCalledWith('Alex', expect.stringContaining('/op Builder'));
  expect(generate).not.toHaveBeenCalled();
  await orchestrator.handleChat(event);
  expect(generate).toHaveBeenCalledOnce();
  await gateway.stop();
});
