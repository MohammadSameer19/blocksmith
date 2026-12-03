import type { BlockRegistry } from '../dsl/block.js';
import {
  blockIdOfState,
  blockName,
  isAirId,
  isAttachedBlock,
  isLightSource,
  parseBlockSpec,
} from '../dsl/block.js';
import type { Vec3 } from '../util/vec.js';
import { CARDINAL_VECTORS, vkey } from '../util/vec.js';
import type { VoxelMap } from './types.js';

export interface LintIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  where?: Vec3;
}

export interface LintOptions {
  registry: BlockRegistry;
}

function isDoor(name: string): boolean {
  return /_door$/.test(name);
}

function isGate(name: string): boolean {
  return /_fence_gate$/.test(name);
}

function neighbors(point: Vec3): Vec3[] {
  return [
    [point[0] + 1, point[1], point[2]],
    [point[0] - 1, point[1], point[2]],
    [point[0], point[1] + 1, point[2]],
    [point[0], point[1] - 1, point[2]],
    [point[0], point[1], point[2] + 1],
    [point[0], point[1], point[2] - 1],
  ];
}

interface FloodResult {
  reached: Set<string>;
  reachedWithDoors: Set<string>;
  enclosed: Set<string>;
}

function floodAir(voxels: VoxelMap, size: Vec3, registry: BlockRegistry): FloodResult {
  const inBounds = (p: Vec3) =>
    p[0] >= -1 && p[0] <= size[0] && p[1] >= 0 && p[1] <= size[1] && p[2] >= -1 && p[2] <= size[2];
  const stateAt = (p: Vec3) => voxels.get(vkey(p[0], p[1], p[2]));
  const passable = (p: Vec3, throughDoors: boolean): boolean => {
    if (p[0] < 0 || p[0] >= size[0] || p[1] < 0 || p[1] >= size[1] || p[2] < 0 || p[2] >= size[2]) {
      return true;
    }
    const voxel = stateAt(p);
    if (!voxel) return true;
    if (isAirId(blockIdOfState(voxel.state))) return true;
    if (!throughDoors) return false;
    const name = blockName(blockIdOfState(voxel.state));
    return isDoor(name) || isGate(name);
  };

  const search = (throughDoors: boolean): Set<string> => {
    const reached = new Set<string>();
    const queue: Vec3[] = [[-1, 0, -1]];
    let head = 0;
    reached.add(vkey(-1, 0, -1));
    while (head < queue.length) {
      const current = queue[head++]!;
      for (const neighbor of neighbors(current)) {
        if (!inBounds(neighbor)) continue;
        const key = vkey(neighbor[0], neighbor[1], neighbor[2]);
        if (reached.has(key)) continue;
        if (!passable(neighbor, throughDoors)) continue;
        reached.add(key);
        queue.push(neighbor);
      }
    }
    return reached;
  };

  const reached = search(false);
  const reachedWithDoors = search(true);
  const enclosed = new Set<string>();
  for (let y = 1; y < size[1]; y++) {
    for (let z = 0; z < size[2]; z++) {
      for (let x = 0; x < size[0]; x++) {
        const key = vkey(x, y, z);
        const voxel = voxels.get(key);
        if (voxel && !isAirId(blockIdOfState(voxel.state))) continue;
        if (!reached.has(key)) enclosed.add(key);
      }
    }
  }
  void registry;
  return { reached, reachedWithDoors, enclosed };
}

function supportIssues(voxels: VoxelMap, registry: BlockRegistry): LintIssue[] {
  const issues: LintIssue[] = [];
  const solidAt = (x: number, y: number, z: number): boolean => {
    const voxel = voxels.get(vkey(x, y, z));
    if (!voxel) return false;
    return !isAirId(blockIdOfState(voxel.state)) && registry.isFullBlock(voxel.state);
  };
  for (const [key, voxel] of voxels) {
    if (!isAttachedBlock(voxel.state)) continue;
    if (isAirId(blockIdOfState(voxel.state))) continue;
    const [x, y, z] = key.split(',').map(Number) as Vec3;
    const name = blockName(blockIdOfState(voxel.state));
    const below = solidAt(x, y - 1, z) || y === 0;
    const above = solidAt(x, y + 1, z);
    const adjacent =
      solidAt(x + 1, y, z) || solidAt(x - 1, y, z) || solidAt(x, y, z + 1) || solidAt(x, y, z - 1);
    let supported = true;
    let expected = '';
    if (name.includes('wall_torch')) {
      supported = adjacent;
      expected = 'a wall';
    } else if (name.endsWith('_torch')) {
      supported = below;
      expected = 'a block below it';
    } else if (name.endsWith('_lantern')) {
      supported = above || below;
      expected = 'a ceiling or floor';
    } else if (name === 'ladder') {
      supported = adjacent;
      expected = 'a wall';
    } else if (name.includes('wall_sign') || name.includes('wall_banner')) {
      supported = adjacent;
      expected = 'a wall';
    } else if (name.endsWith('_sign') || name.endsWith('_banner')) {
      supported = below;
      expected = 'a block below it';
    } else if (name.endsWith('_button') || name === 'lever' || name.endsWith('_rail')) {
      supported = adjacent || below;
      expected = 'a supporting block';
    } else if (
      name.endsWith('_carpet') ||
      name.endsWith('_pressure_plate') ||
      name.endsWith('_sapling') ||
      name.endsWith('_door') ||
      name.endsWith('_bed') ||
      name === 'redstone_wire'
    ) {
      supported = below;
      expected = 'a block below it';
    }
    if (!supported) {
      issues.push({
        severity: 'warning',
        code: 'UNSUPPORTED',
        message: `${name} at ${x} ${y} ${z} has no ${expected}`,
        where: [x, y, z],
      });
    }
  }
  return issues;
}

function checkFloating(voxels: VoxelMap, registry: BlockRegistry): LintIssue[] {
  const solidKeys = new Set<string>();
  for (const [key, voxel] of voxels) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    if (!registry.isFullBlock(voxel.state)) continue;
    solidKeys.add(key);
  }
  const visited = new Set<string>();
  const issues: LintIssue[] = [];
  for (const startKey of solidKeys) {
    if (visited.has(startKey)) continue;
    const queue = [startKey];
    visited.add(startKey);
    let minY = Number.POSITIVE_INFINITY;
    let size = 0;
    let sample: Vec3 = [0, 0, 0];
    while (queue.length > 0) {
      const key = queue.pop()!;
      const [x, y, z] = key.split(',').map(Number) as Vec3;
      minY = Math.min(minY, y);
      size++;
      if (size === 1) sample = [x, y, z];
      for (const neighbor of neighbors([x, y, z])) {
        const neighborKey = vkey(neighbor[0], neighbor[1], neighbor[2]);
        if (solidKeys.has(neighborKey) && !visited.has(neighborKey)) {
          visited.add(neighborKey);
          queue.push(neighborKey);
        }
      }
    }
    if (minY > 0 && size >= 4) {
      issues.push({
        severity: 'warning',
        code: 'FLOATING',
        message: `${size}-block structure starting at ${sample.join(' ')} is not connected to the ground`,
        where: sample,
      });
    }
  }
  return issues;
}

function checkDoorReachability(voxels: VoxelMap, size: Vec3, registry: BlockRegistry): LintIssue[] {
  const issues: LintIssue[] = [];
  for (const [key, voxel] of voxels) {
    const name = blockName(blockIdOfState(voxel.state));
    if (!isDoor(name)) continue;
    let parsed: ReturnType<typeof parseBlockSpec>;
    try {
      parsed = parseBlockSpec(voxel.state);
    } catch {
      continue;
    }
    if (parsed.props.half === 'upper') continue;
    const [x, y, z] = key.split(',').map(Number) as Vec3;
    const exits: Vec3[] = Object.values(CARDINAL_VECTORS)
      .map((direction) => [x + direction[0], y, z + direction[2]] as Vec3)
      .filter((candidate) => {
        const at = voxels.get(vkey(candidate[0], candidate[1], candidate[2]));
        const above = voxels.get(vkey(candidate[0], candidate[1] + 1, candidate[2]));
        const floor = voxels.get(vkey(candidate[0], candidate[1] - 1, candidate[2]));
        const outsidePlan =
          candidate[0] < 0 ||
          candidate[0] >= size[0] ||
          candidate[2] < 0 ||
          candidate[2] >= size[2];
        return (
          (!at || isAirId(blockIdOfState(at.state))) &&
          (!above || isAirId(blockIdOfState(above.state))) &&
          (y === 0 || outsidePlan || (!!floor && registry.isFullBlock(floor.state)))
        );
      });
    if (exits.length === 0) {
      issues.push({
        severity: 'warning',
        code: 'DOOR_BLOCKED',
        message: `Door at ${x} ${y} ${z} has no walkable air on either side or no floor`,
        where: [x, y, z],
      });
    }
  }
  return issues;
}

export function lintVoxels(voxels: VoxelMap, size: Vec3, options: LintOptions): LintIssue[] {
  const { registry } = options;
  const issues: LintIssue[] = [];
  const fillVolume = size[0] * size[1] * size[2];
  let solid = 0;
  let lightSources = 0;
  for (const voxel of voxels.values()) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    solid++;
    if (isLightSource(voxel.state)) lightSources++;
  }
  if (fillVolume > 500 && solid / fillVolume < 0.03) {
    issues.push({
      severity: 'warning',
      code: 'EMPTY_BOUNDING_BOX',
      message: `Only ${solid} blocks fill a ${fillVolume}-block bounding box; the plan wastes space`,
    });
  }

  const layerSolid = new Map<number, number>();
  for (const [key, voxel] of voxels) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    const y = Number(key.split(',')[1]);
    layerSolid.set(y, (layerSolid.get(y) ?? 0) + 1);
  }
  const footprint = size[0] * size[2];
  let roofY = 0;
  for (const [y, count] of [...layerSolid.entries()].sort((a, b) => b[0] - a[0])) {
    if (count >= footprint * 0.35) {
      roofY = y;
      break;
    }
  }
  const hasDoor = [...voxels.values()].some((voxel) =>
    isDoor(blockName(blockIdOfState(voxel.state))),
  );
  const roofed = roofY >= 3;
  if (roofed) {
    const { enclosed, reachedWithDoors } = floodAir(voxels, size, registry);
    if (enclosed.size < 8 && hasDoor) {
      issues.push({
        severity: 'warning',
        code: 'ENCLOSURE_OPEN',
        message: `Roofed structure has no enclosed interior (${enclosed.size} enclosed air cells); check for gaps or missing roof`,
      });
    } else if (enclosed.size >= 8 && ![...enclosed].some((key) => reachedWithDoors.has(key))) {
      issues.push({
        severity: 'warning',
        code: 'NO_ENTRANCE',
        message: 'Interior is fully sealed: no door or doorway connects it to the outside',
      });
    }
    if (lightSources === 0 && enclosed.size >= 16) {
      issues.push({
        severity: 'warning',
        code: 'DARK_INTERIOR',
        message: 'Interior has no light source; add lanterns or torches',
      });
    }
  }

  issues.push(...checkFloating(voxels, registry));
  issues.push(...supportIssues(voxels, registry));
  issues.push(...checkDoorReachability(voxels, size, registry));
  return issues;
}

export function summarizeLint(issues: LintIssue[]): string {
  if (issues.length === 0) return 'lint clean';
  return issues
    .slice(0, 6)
    .map((issue) => `${issue.severity === 'error' ? 'E' : 'W'}: ${issue.message}`)
    .join('; ');
}
