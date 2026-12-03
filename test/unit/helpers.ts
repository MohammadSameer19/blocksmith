import { BuildPlanSchema, type BuildPlan } from '../../src/dsl/schema.js';
import { BlockRegistry } from '../../src/dsl/block.js';
import { voxelizePlan, type VoxelizeResult } from '../../src/dsl/voxelize.js';
import type { Vec3 } from '../../src/util/vec.js';

export const REGISTRY = new BlockRegistry('1.20.4');

export const PALETTE: Record<string, string> = {
  wall: 'minecraft:stone_bricks',
  floor: 'minecraft:oak_planks',
  glass: 'minecraft:glass',
  door: 'minecraft:oak_door',
  light: 'minecraft:lantern',
  stair: 'minecraft:oak_stairs',
  fence: 'minecraft:oak_fence',
  roof: 'minecraft:dark_oak_stairs',
};

export function makePlan(
  ops: unknown[],
  options: {
    size?: Vec3;
    palette?: Record<string, string>;
    phase?: 'foundation' | 'solid' | 'attached' | 'fluid' | 'clear';
    name?: string;
  } = {},
): BuildPlan {
  return BuildPlanSchema.parse({
    version: 1,
    meta: { name: options.name ?? 'Test plan' },
    size: options.size ?? [16, 16, 16],
    terrain: { mode: 'none', foundationDepth: 0 },
    palette: options.palette ?? PALETTE,
    components: [
      {
        id: 'main',
        label: 'Main',
        phase: options.phase ?? 'solid',
        ops,
      },
    ],
  });
}

export function voxelize(plan: BuildPlan, maxBlocks = 100_000): VoxelizeResult {
  return voxelizePlan(plan, {
    registry: REGISTRY,
    maxBlocks,
    allowFluids: true,
  });
}

export function errorMessages(result: VoxelizeResult): string[] {
  return result.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message);
}

export function stateAt(result: VoxelizeResult, position: Vec3): string | undefined {
  return result.voxels.get(position.join(','))?.state;
}

export function expandBoxes(
  boxes: Array<{ min: Vec3; max: Vec3; state: string; phase: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const box of boxes) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        for (let x = box.min[0]; x <= box.max[0]; x++) {
          map.set(`${x},${y},${z}`, `${box.state}|${box.phase}`);
        }
      }
    }
  }
  return map;
}

export function voxelKeys(result: VoxelizeResult): string[] {
  return [...result.voxels.keys()].sort();
}
