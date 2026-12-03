import type { CommandRunner } from '../executor/types.js';
import { parseDataGetResponse, type SnbtValue } from '../materials/snbt.js';
import { yawToCardinal, type Vec3 } from '../util/vec.js';
import type { GameMode, PlayerSnapshot } from './types.js';

export function gameModeFromNumber(value: unknown): GameMode {
  switch (Number(value)) {
    case 0:
      return 'survival';
    case 1:
      return 'creative';
    case 2:
      return 'adventure';
    case 3:
      return 'spectator';
    default:
      return 'unknown';
  }
}

function numberTuple(value: SnbtValue, length: number): number[] | null {
  if (!Array.isArray(value) || value.length < length) return null;
  const numbers = value.slice(0, length).map((entry) => Number(entry));
  return numbers.every((entry) => Number.isFinite(entry)) ? numbers : null;
}

async function dataGet(
  runner: CommandRunner,
  target: string,
  path: string,
): Promise<SnbtValue | null> {
  try {
    const result = await runner.run(`data get entity ${target} ${path}`, {
      timeoutMs: 4_000,
      silentTimeoutMs: 2_000,
    });
    if (!result.ok || result.raw.length === 0) return null;
    return parseDataGetResponse(result.raw.join('\n')).value;
  } catch {
    return null;
  }
}

export interface PlayerFallback {
  position?: Vec3;
  yaw?: number;
  gamemode?: GameMode;
  dimension?: string;
}

/**
 * Resolves position/facing/gamemode/dimension, preferring live entity data and
 * falling back to `/data get` (and then to supplied defaults).
 */
export async function resolvePlayerInfo(
  name: string,
  runner: CommandRunner,
  fallback: PlayerFallback = {},
): Promise<PlayerSnapshot | null> {
  const position = fallback.position
    ? fallback.position
    : (numberTuple(await dataGet(runner, name, 'Pos'), 3) as Vec3 | null);
  if (!position) return null;
  let yaw = fallback.yaw;
  if (yaw === undefined) {
    const rotation = numberTuple(await dataGet(runner, name, 'Rotation'), 2);
    yaw = rotation?.[0];
  }
  let gamemode = fallback.gamemode;
  if (!gamemode || gamemode === 'unknown') {
    const raw = await dataGet(runner, name, 'playerGameType');
    if (raw !== null && raw !== undefined) gamemode = gameModeFromNumber(raw);
  }
  let dimension = fallback.dimension ?? 'minecraft:overworld';
  const rawDimension = await dataGet(runner, name, 'Dimension');
  if (typeof rawDimension === 'string' && rawDimension) dimension = rawDimension;
  return {
    name,
    position: [Math.floor(position[0]), Math.floor(position[1]), Math.floor(position[2])],
    yaw: yaw ?? 0,
    facing: yawToCardinal(yaw ?? 0),
    gamemode: gamemode ?? 'unknown',
    dimension,
    op: null,
  };
}
