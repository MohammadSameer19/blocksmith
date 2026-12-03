import type { Phase } from '../dsl/constants.js';
import { PHASE_ORDER } from '../dsl/constants.js';
import type { VoxelMap } from './types.js';
import { parseVkey, vkey, type Vec3 } from '../util/vec.js';

export interface VoxelBox {
  min: Vec3;
  max: Vec3;
  state: string;
  phase: Phase;
  volume: number;
}

export interface MergeOptions {
  includeAir?: boolean;
}

/** Greedy 3-D merging of equal-state voxels into axis-aligned boxes. */
export function mergeVoxels(voxels: VoxelMap, options: MergeOptions = {}): VoxelBox[] {
  const includeAir = options.includeAir ?? true;
  const entries = [...voxels.entries()]
    .filter(([, voxel]) => includeAir || !voxel.state.endsWith('air'))
    .sort(([a], [b]) => {
      const pa = parseVkey(a);
      const pb = parseVkey(b);
      return pa[1] - pb[1] || pa[2] - pb[2] || pa[0] - pb[0];
    });

  const visited = new Set<string>();
  const boxes: VoxelBox[] = [];

  for (const [key, voxel] of entries) {
    if (visited.has(key)) continue;
    const [x, y, z] = parseVkey(key);
    let x2 = x;
    while (
      voxels.get(vkey(x2 + 1, y, z))?.state === voxel.state &&
      voxels.get(vkey(x2 + 1, y, z))?.phase === voxel.phase &&
      !visited.has(vkey(x2 + 1, y, z))
    ) {
      x2++;
    }
    let z2 = z;
    while (z2 + 1 < Number.MAX_SAFE_INTEGER) {
      const nextZ = z2 + 1;
      let rowOk = true;
      for (let x3 = x; x3 <= x2; x3++) {
        const cell = voxels.get(vkey(x3, y, nextZ));
        if (
          !cell ||
          cell.state !== voxel.state ||
          cell.phase !== voxel.phase ||
          visited.has(vkey(x3, y, nextZ))
        ) {
          rowOk = false;
          break;
        }
      }
      if (!rowOk) break;
      z2 = nextZ;
    }
    let y2 = y;
    while (y2 + 1 < Number.MAX_SAFE_INTEGER) {
      const nextY = y2 + 1;
      let slabOk = true;
      for (let z3 = z; z3 <= z2 && slabOk; z3++) {
        for (let x3 = x; x3 <= x2; x3++) {
          const cell = voxels.get(vkey(x3, nextY, z3));
          if (
            !cell ||
            cell.state !== voxel.state ||
            cell.phase !== voxel.phase ||
            visited.has(vkey(x3, nextY, z3))
          ) {
            slabOk = false;
            break;
          }
        }
      }
      if (!slabOk) break;
      y2 = nextY;
    }
    for (let y3 = y; y3 <= y2; y3++) {
      for (let z3 = z; z3 <= z2; z3++) {
        for (let x3 = x; x3 <= x2; x3++) visited.add(vkey(x3, y3, z3));
      }
    }
    boxes.push({
      min: [x, y, z],
      max: [x2, y2, z2],
      state: voxel.state,
      phase: voxel.phase,
      volume: (x2 - x + 1) * (y2 - y + 1) * (z2 - z + 1),
    });
  }

  boxes.sort(
    (a, b) =>
      PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] ||
      a.min[1] - b.min[1] ||
      a.min[2] - b.min[2] ||
      a.min[0] - b.min[0],
  );
  return boxes;
}

export function splitBox(box: VoxelBox, limit: number): VoxelBox[] {
  if (limit <= 0) return [box];
  if (box.volume <= limit) return [box];
  const spans: Vec3 = [
    box.max[0] - box.min[0] + 1,
    box.max[1] - box.min[1] + 1,
    box.max[2] - box.min[2] + 1,
  ];
  const axis = spans.indexOf(Math.max(...spans));
  const midpoint = Math.floor((box.min[axis]! + box.max[axis]!) / 2);
  const left: VoxelBox = {
    ...box,
    max: [...box.max] as Vec3,
    volume: 0,
  };
  const right: VoxelBox = {
    ...box,
    min: [...box.min] as Vec3,
    volume: 0,
  };
  left.max[axis] = midpoint;
  right.min[axis] = midpoint + 1;
  const computeVolume = (candidate: VoxelBox) =>
    (candidate.max[0] - candidate.min[0] + 1) *
    (candidate.max[1] - candidate.min[1] + 1) *
    (candidate.max[2] - candidate.min[2] + 1);
  left.volume = computeVolume(left);
  right.volume = computeVolume(right);
  return [...splitBox(left, limit), ...splitBox(right, limit)];
}

export function splitBoxes(boxes: VoxelBox[], limit: number): VoxelBox[] {
  if (limit <= 0) return boxes;
  return boxes.flatMap((box) => splitBox(box, limit));
}

export function expandBoxes(boxes: VoxelBox[]): VoxelMap {
  const map: VoxelMap = new Map();
  for (const box of boxes) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        for (let x = box.min[0]; x <= box.max[0]; x++) {
          map.set(vkey(x, y, z), { state: box.state, phase: box.phase });
        }
      }
    }
  }
  return map;
}

export function countBoxesVolume(boxes: VoxelBox[]): number {
  return boxes.reduce((sum, box) => sum + box.volume, 0);
}
