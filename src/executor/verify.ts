import { blockIdOfState, isAirId, parseBlockSpec } from '../dsl/block.js';
import type { VoxelMap } from '../voxel/types.js';
import { parseVkey, vkey, type Vec3 } from '../util/vec.js';
import type { CompiledCommand } from './compiler.js';
import type { VerificationResult, WorldReader } from './types.js';

export function stateString(id: string, properties: Record<string, string> = {}): string {
  const entries = Object.entries(properties).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return id;
  return `${id}[${entries.map(([key, value]) => `${key}=${value}`).join(',')}]`;
}

/**
 * Compare an observed block state with an expected one. Extra default
 * properties on the observed block are allowed; missing expected properties are
 * not. This tolerates mineflayer adding default states.
 */
export function statesMatch(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  let wanted;
  try {
    wanted = parseBlockSpec(expected);
  } catch {
    return actual === expected;
  }
  const actualId = blockIdOfState(actual);
  if (actualId !== wanted.id) return false;
  if (Object.keys(wanted.props).length === 0) return true;
  let observed;
  try {
    observed = parseBlockSpec(actual);
  } catch {
    return false;
  }
  return Object.entries(wanted.props).every(([key, value]) => observed.props[key] === value);
}

/** Deterministic pseudo-random sample of non-air voxels. */
export function sampleVoxels(
  voxels: VoxelMap,
  count: number,
  seed = 0x9e3779b9,
): Array<{ position: Vec3; expected: string }> {
  const entries = [...voxels.entries()]
    .filter(([, voxel]) => !voxel.state.endsWith('air'))
    .sort(([a], [b]) => a.localeCompare(b));
  return pickSamples(
    entries.map(([key, voxel]) => ({ position: parseVkey(key), expected: voxel.state })),
    count,
    seed,
  );
}

/**
 * Sample non-air blocks from compiled commands. Compiled commands carry world
 * coordinates, unlike the local coordinates in the voxel IR.
 */
export function sampleCompiled(
  commands: readonly CompiledCommand[],
  count: number,
  seed = 0x9e3779b9,
): Array<{ position: Vec3; expected: string }> {
  const seen = new Set<string>();
  const entries: Array<{ position: Vec3; expected: string }> = [];
  for (const command of commands) {
    if (isAirId(blockIdOfState(command.state))) continue;
    for (let y = command.from[1]; y <= command.to[1]; y++) {
      for (let z = command.from[2]; z <= command.to[2]; z++) {
        for (let x = command.from[0]; x <= command.to[0]; x++) {
          const key = vkey(x, y, z);
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({ position: [x, y, z], expected: command.state });
        }
      }
    }
  }
  return pickSamples(entries, count, seed);
}

function pickSamples(
  entries: Array<{ position: Vec3; expected: string }>,
  count: number,
  seed: number,
): Array<{ position: Vec3; expected: string }> {
  if (entries.length === 0 || count <= 0) return [];
  const samples: Array<{ position: Vec3; expected: string }> = [];
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  if (entries.length <= count) return entries;
  const used = new Set<number>();
  while (samples.length < count) {
    const index = next() % entries.length;
    if (used.has(index)) continue;
    used.add(index);
    samples.push(entries[index]!);
  }
  return samples;
}

export async function verifySamples(
  reader: WorldReader,
  samples: Array<{ position: Vec3; expected: string }>,
): Promise<VerificationResult> {
  const mismatches: VerificationResult['mismatches'] = [];
  let matched = 0;
  for (const sample of samples) {
    let actual: string | null = null;
    try {
      actual = await reader.blockAt(sample.position);
    } catch {
      actual = null;
    }
    if (statesMatch(actual, sample.expected)) matched++;
    else mismatches.push({ position: sample.position, expected: sample.expected, actual });
  }
  return {
    ok: mismatches.length === 0,
    sampled: samples.length,
    matched,
    mismatches,
  };
}

export function describeMismatch(mismatch: VerificationResult['mismatches'][number]): string {
  return `${mismatch.position.join(' ')} expected ${mismatch.expected}, found ${mismatch.actual ?? 'unloaded'}`;
}
