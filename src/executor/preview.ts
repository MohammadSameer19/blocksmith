import type { CompiledPlan } from './compiler.js';
import { planFootprint } from './compiler.js';
import type { Vec3 } from '../util/vec.js';

export interface PreviewOptions {
  particle?: string;
  /** Spacing between particles along an edge. */
  step?: number;
  maxCommands?: number;
}

function line(from: Vec3, to: Vec3, step: number): Vec3[] {
  const points: Vec3[] = [];
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const length = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  const count = Math.max(1, Math.ceil(length / Math.max(1, step)));
  for (let index = 0; index <= count; index++) {
    const t = index / count;
    points.push([
      Math.round(from[0] + dx * t),
      Math.round(from[1] + dy * t),
      Math.round(from[2] + dz * t),
    ]);
  }
  return points;
}

function particleCommand(particle: string, point: Vec3, player: string): string {
  return `particle ${particle} ${point[0]} ${point[1]} ${point[2]} 0 0 0 0 1 force ${player}`;
}

/**
 * Outline the build volume with particles, visible only to the player. This is
 * the v1 preview; block-display ghosts are a stretch goal.
 */
export function previewCommands(
  compiled: CompiledPlan,
  player: string,
  options: PreviewOptions = {},
): string[] {
  const particle = options.particle ?? 'end_rod';
  const step = options.step ?? 2;
  const maxCommands = options.maxCommands ?? 240;
  const { from, to } = planFootprint(compiled);
  const points = new Map<string, Vec3>();
  const add = (list: Vec3[]) => {
    for (const point of list) points.set(point.join(','), point);
  };

  add(line([from[0], from[1], from[2]], [to[0], from[1], from[2]], step));
  add(line([from[0], from[1], to[2]], [to[0], from[1], to[2]], step));
  add(line([from[0], from[1], from[2]], [from[0], from[1], to[2]], step));
  add(line([to[0], from[1], from[2]], [to[0], from[1], to[2]], step));

  add(line([from[0], to[1], from[2]], [to[0], to[1], from[2]], step));
  add(line([from[0], to[1], to[2]], [to[0], to[1], to[2]], step));
  add(line([from[0], to[1], from[2]], [from[0], to[1], to[2]], step));
  add(line([to[0], to[1], from[2]], [to[0], to[1], to[2]], step));

  for (const [x, z] of [
    [from[0], from[2]],
    [to[0], from[2]],
    [from[0], to[2]],
    [to[0], to[2]],
  ] as Array<[number, number]>) {
    add(line([x, from[1], z], [x, to[1], z], step));
  }

  return [...points.values()]
    .slice(0, maxCommands)
    .map((point) => particleCommand(particle, point, player));
}

export function previewSummary(compiled: CompiledPlan): string {
  return `${compiled.rotatedSize.join('x')} at ${compiled.origin.join(' ')} (${compiled.totalBlocks} blocks, ${compiled.commands.length} commands)`;
}
