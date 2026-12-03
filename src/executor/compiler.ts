import type { BuildPlan } from '../dsl/schema.js';
import type { Phase } from '../dsl/constants.js';
import { PHASE_ORDER } from '../dsl/constants.js';
import { rotateBlockState, rotatePoint, rotatedSize } from '../dsl/rotate.js';
import type { Rotation } from '../dsl/constants.js';
import { mergeVoxels, splitBoxes, type VoxelBox } from '../voxel/merge.js';
import type { VoxelMap } from '../voxel/types.js';
import { parseVkey, vkey, type Vec3 } from '../util/vec.js';

export interface CompileOptions {
  /** World position of the rotated plan's (0,0,0) voxel. */
  origin: Vec3;
  rotation?: Rotation;
  /** Maximum blocks per /fill command. Minecraft's default is 32768. */
  fillLimit?: number;
  /** Use `replace` on every command so existing blocks are overwritten. */
  replace?: boolean;
}

export interface CompiledCommand {
  index: number;
  phase: Phase;
  kind: 'fill' | 'setblock';
  state: string;
  from: Vec3;
  to: Vec3;
  volume: number;
  command: string;
}

export interface CompiledPlan {
  commands: CompiledCommand[];
  /** Number of non-air voxels placed by the plan. */
  totalBlocks: number;
  commandsPerPhase: Record<Phase, number>;
  size: Vec3;
  rotatedSize: Vec3;
  origin: Vec3;
  rotation: Rotation;
  fillLimit: number;
}

export const DEFAULT_FILL_LIMIT = 32_768;

export function transformVoxels(voxels: VoxelMap, size: Vec3, rotation: Rotation): VoxelMap {
  if (rotation === 0) return voxels;
  const result: VoxelMap = new Map();
  for (const [key, voxel] of voxels) {
    const [x, y, z] = parseVkey(key);
    const [rx, ry, rz] = rotatePoint([x, y, z], size, rotation);
    result.set(vkey(rx, ry, rz), {
      state: rotateBlockState(voxel.state, rotation),
      phase: voxel.phase,
    });
  }
  return result;
}

/** Merge voxels into boxes, order them for construction, and split oversized fills. */
export function boxesForPlan(voxels: VoxelMap, options: { fillLimit?: number } = {}): VoxelBox[] {
  const fillLimit = options.fillLimit ?? DEFAULT_FILL_LIMIT;
  const merged = mergeVoxels(voxels, { includeAir: true });
  const ordered = [...merged].sort(
    (a, b) =>
      PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] ||
      a.min[1] - b.min[1] ||
      a.min[2] - b.min[2] ||
      a.min[0] - b.min[0],
  );
  return splitBoxes(ordered, fillLimit);
}

export function buildFillCommand(
  state: string,
  from: Vec3,
  to: Vec3,
  options: { replace?: boolean } = {},
): string {
  const suffix = options.replace === false ? '' : ' replace';
  return `fill ${from[0]} ${from[1]} ${from[2]} ${to[0]} ${to[1]} ${to[2]} ${state}${suffix}`;
}

export function buildSetblockCommand(
  state: string,
  at: Vec3,
  options: { replace?: boolean } = {},
): string {
  const suffix = options.replace === false ? '' : ' replace';
  return `setblock ${at[0]} ${at[1]} ${at[2]} ${state}${suffix}`;
}

export function compilePlan(
  plan: BuildPlan,
  voxels: VoxelMap,
  options: CompileOptions,
): CompiledPlan {
  const rotation = options.rotation ?? 0;
  const fillLimit = options.fillLimit ?? DEFAULT_FILL_LIMIT;
  const rotated = transformVoxels(voxels, plan.size, rotation);
  const finalSize = rotatedSize(plan.size, rotation);
  const boxes = boxesForPlan(rotated, { fillLimit });

  const commands: CompiledCommand[] = [];
  const commandsPerPhase: Record<Phase, number> = {
    clear: 0,
    foundation: 0,
    solid: 0,
    attached: 0,
    fluid: 0,
  };
  let totalBlocks = 0;
  for (const box of boxes) {
    const from: Vec3 = [
      box.min[0] + options.origin[0],
      box.min[1] + options.origin[1],
      box.min[2] + options.origin[2],
    ];
    const to: Vec3 = [
      box.max[0] + options.origin[0],
      box.max[1] + options.origin[1],
      box.max[2] + options.origin[2],
    ];
    const kind = box.volume === 1 ? 'setblock' : 'fill';
    const command =
      kind === 'fill'
        ? buildFillCommand(box.state, from, to, { replace: options.replace })
        : buildSetblockCommand(box.state, from, { replace: options.replace });
    commands.push({
      index: commands.length,
      phase: box.phase,
      kind,
      state: box.state,
      from,
      to,
      volume: box.volume,
      command,
    });
    commandsPerPhase[box.phase]++;
    if (!box.state.endsWith('air')) totalBlocks += box.volume;
  }

  return {
    commands,
    totalBlocks,
    commandsPerPhase,
    size: plan.size,
    rotatedSize: finalSize,
    origin: options.origin,
    rotation,
    fillLimit,
  };
}

/** Group commands by phase while preserving construction order. */
export function groupCommandsByPhase(
  compiled: CompiledPlan,
): Array<{ phase: Phase; commands: CompiledCommand[] }> {
  const groups = new Map<Phase, CompiledCommand[]>();
  for (const command of compiled.commands) {
    const group = groups.get(command.phase) ?? [];
    group.push(command);
    groups.set(command.phase, group);
  }
  return [...groups.entries()]
    .sort((a, b) => PHASE_ORDER[a[0]] - PHASE_ORDER[b[0]])
    .map(([phase, commands]) => ({ phase, commands }));
}

export function planFootprint(compiled: CompiledPlan): { from: Vec3; to: Vec3 } {
  return {
    from: compiled.origin,
    to: [
      compiled.origin[0] + compiled.rotatedSize[0] - 1,
      compiled.origin[1] + compiled.rotatedSize[1] - 1,
      compiled.origin[2] + compiled.rotatedSize[2] - 1,
    ],
  };
}

/** Render a dry-run script (one command per line) for review or manual execution. */
export function renderCommandScript(compiled: CompiledPlan): string {
  const lines = [
    `# BlockSmith dry run: ${compiled.commands.length} commands, ${compiled.totalBlocks} blocks`,
    `# origin ${compiled.origin.join(' ')} rotation ${compiled.rotation}`,
  ];
  for (const group of groupCommandsByPhase(compiled)) {
    lines.push(`# phase: ${group.phase} (${group.commands.length} commands)`);
    for (const command of group.commands) lines.push(command.command);
  }
  return lines.join('\n');
}
