import type { BuildPlan } from '../dsl/schema.js';
import { parseBlockSpec } from '../dsl/block.js';
import type { VoxelBox } from '../voxel/merge.js';
import { splitBox } from '../voxel/merge.js';
import type { Vec3 } from '../util/vec.js';
import type { CompiledPlan } from './compiler.js';
import { planFootprint } from './compiler.js';
import { buildFillCommand } from './compiler.js';

export interface TerrainPreparation {
  commands: string[];
  warnings: string[];
  foundationDepth: number;
  mode: 'flatten' | 'adapt' | 'none';
}

export function resolvePaletteBlock(
  plan: BuildPlan,
  role: string,
  fallback = 'minecraft:cobblestone',
): string {
  const candidates = [role, 'foundation', 'base', 'wall'];
  for (const candidate of candidates) {
    const spec = plan.palette[candidate];
    if (!spec) continue;
    if (spec.startsWith('$')) continue;
    try {
      return parseBlockSpec(spec).id;
    } catch {
      continue;
    }
  }
  return fallback;
}

function boxCommands(state: string, from: Vec3, to: Vec3, fillLimit: number): string[] {
  const box: VoxelBox = {
    min: from,
    max: to,
    state,
    phase: 'foundation',
    volume: (to[0] - from[0] + 1) * (to[1] - from[1] + 1) * (to[2] - from[2] + 1),
  };
  return splitBox(box, fillLimit).map((part) =>
    buildFillCommand(state, part.min, part.max, { replace: true }),
  );
}

/**
 * Prepare the site. `flatten` clears the build volume and lays a foundation
 * beneath it; `none` trusts the site; `adapt` currently behaves like flatten
 * (adaptive terrain is a documented stretch goal).
 */
export function prepareTerrain(
  plan: BuildPlan,
  compiled: CompiledPlan,
  options: { fillLimit?: number } = {},
): TerrainPreparation {
  const fillLimit = options.fillLimit ?? 32_768;
  const mode = plan.terrain?.mode ?? 'flatten';
  if (mode === 'none') {
    return { commands: [], warnings: [], foundationDepth: 0, mode };
  }
  const warnings: string[] = [];
  if (mode === 'adapt') {
    warnings.push('Adaptive terrain is not implemented yet; using flatten.');
  }
  const { from, to } = planFootprint(compiled);
  const commands = boxCommands('minecraft:air', [from[0], from[1], from[2]], to, fillLimit);

  const foundationDepth = Math.max(0, plan.terrain?.foundationDepth ?? 3);
  if (foundationDepth > 0) {
    const foundation = plan.terrain?.foundationBlock
      ? plan.terrain.foundationBlock.startsWith('$')
        ? resolvePaletteBlock(plan, plan.terrain.foundationBlock.slice(1))
        : parseBlockSpec(plan.terrain.foundationBlock).id
      : resolvePaletteBlock(plan, 'foundation');
    commands.push(
      ...boxCommands(
        foundation,
        [from[0], from[1] - foundationDepth, from[2]],
        [to[0], from[1] - 1, to[2]],
        fillLimit,
      ),
    );
  }
  return { commands, warnings, foundationDepth, mode };
}

export interface ForceloadArea {
  from: Vec3;
  to: Vec3;
}

/** Chunk coordinates touched by the build footprint. */
export function forceloadChunks(area: ForceloadArea): {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
} {
  return {
    x1: area.from[0] >> 4,
    z1: area.from[2] >> 4,
    x2: area.to[0] >> 4,
    z2: area.to[2] >> 4,
  };
}

export function forceloadCommands(area: ForceloadArea, action: 'add' | 'remove'): string[] {
  const chunks = forceloadChunks(area);
  return [`forceload ${action} ${chunks.x1} ${chunks.z1} ${chunks.x2} ${chunks.z2}`];
}
