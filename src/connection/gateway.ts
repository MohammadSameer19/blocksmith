import { createBot, type Bot } from 'mineflayer';
import { Vec3 as MinecraftVec3 } from 'vec3';
import type { ConnectionConfig } from '../config/schema.js';
import { computeBackoff } from '../util/async.js';
import type { Logger } from '../util/logger.js';
import { yawToCardinal, type Vec3 } from '../util/vec.js';
import { tellrawCommands } from '../chat/tellraw.js';
import { worldBlockState } from '../executor/undo.js';
import type { CommandResult, RunCommandOptions } from '../executor/types.js';
import type { ChatEvent, Gateway, PlayerSnapshot } from './types.js';
import { gameModeFromNumber, resolvePlayerInfo } from './playerInfo.js';
import { commandRoundTrip, type RoundTrip } from './runCommand.js';
import { parseGameruleValue } from '../executor/gamerules.js';
import { planConnection, serverCommand } from './compatibility.js';
import { startProxy } from './viaproxy.js';

export interface MineflayerGatewayOptions {
  connection: ConnectionConfig;
  logger?: Logger;
}

const SPAWN_TIMEOUT_MS = 45_000;

function normalizePosition(position: { x: number; y: number; z: number }): Vec3 {
  return [Math.floor(position.x), Math.floor(position.y), Math.floor(position.z)];
}

/**
 * Owns the Mineflayer bot. Keeps event subscriptions stable across reconnects
 * and reconnects with exponential backoff.
 */
export class MineflayerGateway implements Gateway {
  private playerName: string;
  private readonly connection: ConnectionConfig;
  private readonly logger: Logger | undefined;
  private bot: Bot | null = null;
  private proxy?: Awaited<ReturnType<typeof startProxy>>;
  private stopping = false;
  private spawnResolve: (() => void) | null = null;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private reconnectAttempt = 0;
  private connectedOnce = false;
  private op: boolean | null = null;
  private readonly messageSubscribers = new Set<(message: string) => void>();
  private readonly chatSubscribers = new Set<(event: ChatEvent) => void>();
  private readonly joinSubscribers = new Set<
    (info: { username: string; reconnect: boolean }) => void
  >();
  private lastRunAt = 0;

  constructor(options: MineflayerGatewayOptions) {
    this.connection = options.connection;
    this.logger = options.logger;
    this.playerName =
      this.connection.auth === 'microsoft' ? '<bot-player-name>' : this.connection.username;
  }

  get username(): string {
    return this.playerName;
  }

  get connected(): boolean {
    return this.bot !== null;
  }

  opStatus(): boolean | null {
    return this.op;
  }

  async start(): Promise<void> {
    this.stopping = false;
    try {
      await this.connectOnce();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.proxy?.stop();
    this.proxy = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const bot = this.bot;
    this.bot = null;
    if (bot) {
      try {
        bot.end('BlockSmith shutting down');
      } catch {
        /* already closed */
      }
    }
  }

  private async connectOnce(): Promise<void> {
    const c = this.connection;
    const plan = c.version !== 'auto' || c.transport !== 'direct' ? planConnection(c) : undefined;
    const local = c.transport === 'viaproxy';
    if (local && !this.proxy) {
      const proxy = await startProxy(c, c.version);
      if (this.stopping) {
        proxy.stop();
        return;
      }
      this.proxy = proxy;
      proxy.child.once('exit', () => {
        if (this.proxy === proxy) this.proxy = undefined;
      });
    }
    const options: Record<string, unknown> = {
      host: local ? '127.0.0.1' : c.host,
      port: local ? c.proxyPort : c.port,
      username: this.connection.username,
      auth: local ? 'offline' : c.auth,
      chatLengthLimit: 250,
    };
    if (plan) options.version = plan.client;
    this.logger?.info(
      { host: c.host, port: c.port, username: this.username, ...plan },
      'Connecting to Minecraft',
    );
    const bot = createBot(options as unknown as Parameters<typeof createBot>[0]);
    this.bot = bot;

    bot.on('messagestr', (message: string) => {
      for (const subscriber of this.messageSubscribers) {
        try {
          subscriber(message);
        } catch {
          /* subscriber errors must not break the bot */
        }
      }
    });
    bot.on('chat', (username: string, message: string) => {
      if (username === bot.username) return;
      for (const subscriber of this.chatSubscribers) {
        try {
          subscriber({ player: username, message });
        } catch {
          /* ignore */
        }
      }
    });
    bot.on('whisper', (username: string, message: string) => {
      if (username === bot.username) return;
      for (const subscriber of this.chatSubscribers) {
        try {
          subscriber({ player: username, message });
        } catch {
          /* ignore */
        }
      }
    });
    bot.on('error', (error: Error) => {
      this.logger?.warn({ err: error.message }, 'Mineflayer error');
    });
    bot.on('kicked', (reason: string) => {
      this.logger?.warn({ reason }, 'Kicked from the server');
    });

    await new Promise<void>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`Timed out after ${SPAWN_TIMEOUT_MS}ms waiting for the bot to spawn`));
      }, SPAWN_TIMEOUT_MS);
      this.spawnResolve = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.spawnResolve = null;
        resolve();
      };
      bot.once('spawn', () => this.spawnResolve?.());
      bot.once('error', (error: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.spawnResolve = null;
        reject(error);
      });
      bot.once('end', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.spawnResolve = null;
        reject(new Error('Connection ended before the bot spawned'));
      });
    }).catch((error) => {
      this.bot = null;
      try {
        bot.end();
      } catch {
        /* ignore */
      }
      throw error;
    });

    this.playerName = bot.username;
    let ready = false;
    bot.once('end', () => {
      if (this.bot !== bot) return;
      this.bot = null;
      this.logger?.warn('Disconnected from the Minecraft server');
      if (ready) this.scheduleReconnect();
    });

    // Spawn fires before the surrounding chunk data arrives. Wait for it so
    // callers can read blocks immediately (undo capture, verification).
    try {
      await bot.waitForChunksToLoad();
    } catch (error) {
      this.logger?.warn({ err: String(error) }, 'World chunks did not load in time');
    }

    if (this.bot !== bot) throw new Error('Disconnected while loading world chunks');
    ready = true;

    this.reconnectAttempt = 0;
    const reconnect = this.connectedOnce;
    this.connectedOnce = true;
    this.logger?.info({ username: this.username, reconnect }, 'Bot spawned');
    for (const subscriber of this.joinSubscribers) {
      try {
        subscriber({ username: this.username, reconnect });
      } catch {
        /* ignore */
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping) return;
    if (!this.connection.reconnect) {
      this.proxy?.stop();
      this.proxy = undefined;
      this.logger?.warn('Reconnect is disabled; the bot will stay offline');
      return;
    }
    const delay = computeBackoff(
      this.reconnectAttempt,
      this.connection.reconnectBaseDelayMs,
      this.connection.reconnectMaxDelayMs,
    );
    this.reconnectAttempt++;
    this.logger?.info({ delayMs: delay }, 'Reconnecting after backoff');
    // Keep the CLI alive even when the server socket was its last active handle.
    this.reconnectTimer = setTimeout(() => {
      this.connectOnce().catch((error) => {
        this.logger?.warn({ err: String(error) }, 'Reconnect attempt failed');
        this.scheduleReconnect();
      });
    }, delay);
  }

  private roundTrip(): RoundTrip {
    return {
      send: (command) => {
        const bot = this.bot;
        if (!bot) throw new Error('The bot is not connected');
        const text = command.startsWith('/') ? command : `/${command}`;
        this.lastRunAt = Date.now();
        bot.chat(
          serverCommand(
            text,
            this.connection.version === 'auto' ? (bot.version ?? '') : this.connection.version,
          ),
        );
      },
      subscribe: (handler) => {
        this.messageSubscribers.add(handler);
        return () => this.messageSubscribers.delete(handler);
      },
    };
  }

  async run(command: string, options: RunCommandOptions = {}): Promise<CommandResult> {
    if (!this.bot) {
      return {
        ok: false,
        command,
        raw: [],
        error: 'The bot is not connected',
        elapsedMs: 0,
      };
    }
    return commandRoundTrip(this.roundTrip(), command, options);
  }

  chat(message: string): void {
    this.bot?.chat(message);
  }

  async tell(target: string, message: string): Promise<void> {
    if (!this.bot) return;
    const safeTarget = /^[A-Za-z0-9_]{1,16}$/.test(target) ? target : '@a';
    const commands = tellrawCommands(safeTarget, message);
    for (const command of commands) {
      const result = await this.run(command, { timeoutMs: 4_000, silentTimeoutMs: 400 });
      if (!result.ok) {
        // tellraw needs OP; a plain whisper is the fallback.
        const plain = command
          .slice(command.indexOf(' ') + 1)
          .slice(0, 180)
          .replace(/\n/g, ' ');
        try {
          this.bot.chat(`/msg ${safeTarget} ${plain}`);
        } catch {
          /* give up */
        }
      }
    }
  }

  async blockAt(position: Vec3): Promise<string | null> {
    const bot = this.bot;
    if (!bot) return null;
    try {
      const block = bot.blockAt(new MinecraftVec3(position[0], position[1], position[2]));
      return worldBlockState(block);
    } catch {
      return null;
    }
  }

  async getPlayer(name: string): Promise<PlayerSnapshot | null> {
    const bot = this.bot;
    if (!bot) return null;
    const key = Object.keys(bot.players).find(
      (candidate) => candidate.toLowerCase() === name.toLowerCase(),
    );
    const player = key ? bot.players[key] : undefined;
    let fallback = {};
    if (player) {
      const entity = player.entity as
        { position?: { x: number; y: number; z: number }; yaw?: number } | undefined;
      fallback = {
        ...(entity?.position ? { position: normalizePosition(entity.position) } : {}),
        ...(entity?.yaw !== undefined ? { yaw: entity.yaw } : {}),
        gamemode: gameModeFromNumber(player.gamemode),
        dimension: bot.game.dimension ? `minecraft:${bot.game.dimension}` : undefined,
      };
    }
    const info = await resolvePlayerInfo(name, this, fallback);
    if (!info) return null;
    return {
      ...info,
      facing: yawToCardinal(info.yaw),
      op: this.op,
    };
  }

  onlinePlayers(): string[] {
    return Object.keys(this.bot?.players ?? {}).filter((name) => name !== this.username);
  }

  onChat(listener: (event: ChatEvent) => void): () => void {
    this.chatSubscribers.add(listener);
    return () => this.chatSubscribers.delete(listener);
  }

  onJoin(listener: (info: { username: string; reconnect: boolean }) => void): () => void {
    this.joinSubscribers.add(listener);
    return () => this.joinSubscribers.delete(listener);
  }

  async probeOp(): Promise<boolean | null> {
    if (!this.bot) return null;
    const result = await this.run('gamerule sendCommandFeedback', {
      timeoutMs: 5_000,
      silentTimeoutMs: 2_500,
    });
    const text = `${result.raw.join('\n')}\n${result.error ?? ''}`;
    if (parseGameruleValue(result.raw) !== undefined) {
      this.op = true;
    } else if (/permission|Unknown or incomplete command|not allowed/i.test(text)) {
      this.op = false;
    } else {
      this.op = null;
    }
    return this.op;
  }

  lastCommandAt(): number {
    return this.lastRunAt;
  }
}
