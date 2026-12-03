import { isAirId, blockIdOfState } from '../dsl/block.js';
import type { Rotation } from '../dsl/constants.js';
import type { WorldReader } from './types.js';
import { CARDINALS, CARDINAL_VECTORS, type Cardinal, type Vec3 } from '../util/vec.js';

/** Rotation that turns the plan's south-facing front toward the player. */
export function rotationForFacing(facing: Cardinal): Rotation {
  return (CARDINALS.indexOf(facing) * 90) as Rotation;
}

export interface AnchorOptions {
  playerPosition: Vec3;
  facing: Cardinal;
  rotatedSize: Vec3;
  distance: number;
  override?: Vec3;
}

/**
 * Place the building in front of the player, centered on their look direction,
 * with the near edge `distance` blocks away. Ground level is found by scanning
 * down from the player's feet. Falls back to the player's Y if the ground cannot
 * be read (e.g. unloaded chunks).
 */
export async function resolveAnchor(reader: WorldReader, options: AnchorOptions): Promise<Vec3> {
  if (options.override) return options.override;
  const [sx, , sz] = options.rotatedSize;
  const direction = CARDINAL_VECTORS[options.facing];
  const alongZ = options.facing === 'north' || options.facing === 'south';
  const halfDepth = Math.floor((alongZ ? sz : sx) / 2);
  const offset = Math.max(0, options.distance) + halfDepth;
  const centerX = options.playerPosition[0] + direction[0] * offset;
  const centerZ = options.playerPosition[2] + direction[2] * offset;
  const originX = centerX - Math.floor(sx / 2);
  const originZ = centerZ - Math.floor(sz / 2);

  const baseY = Math.floor(options.playerPosition[1]);
  let groundY = baseY;
  for (let y = baseY + 2; y >= baseY - 8; y--) {
    let state: string | null;
    try {
      state = await reader.blockAt([centerX, y, centerZ]);
    } catch {
      state = null;
    }
    if (state === null) continue;
    const id = blockIdOfState(state);
    if (!isAirId(id)) {
      groundY = y;
      break;
    }
  }
  return [originX, groundY + 1, originZ];
}
