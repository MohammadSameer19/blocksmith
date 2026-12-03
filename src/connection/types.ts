import type { CommandRunner, RunCommandOptions, WorldReader } from '../executor/types.js';
import type { Cardinal } from '../util/vec.js';
import type { Vec3 } from '../util/vec.js';

export interface ChatEvent {
  player: string;
  message: string;
}

export type GameMode = 'survival' | 'creative' | 'adventure' | 'spectator' | 'unknown';

export interface PlayerSnapshot {
  name: string;
  position: Vec3;
  yaw: number;
  facing: Cardinal;
  gamemode: GameMode;
  dimension: string;
  op: boolean | null;
}

export interface Gateway extends CommandRunner, WorldReader {
  readonly username: string;
  readonly connected: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  chat(message: string): void;
  tell(target: string, message: string): Promise<void>;
  getPlayer(name: string): Promise<PlayerSnapshot | null>;
  onlinePlayers(): string[];
  onChat(listener: (event: ChatEvent) => void): () => void;
  onJoin(listener: (info: { username: string; reconnect: boolean }) => void): () => void;
  opStatus(): boolean | null;
  probeOp(): Promise<boolean | null>;
}

export type { CommandRunner, RunCommandOptions, WorldReader };
