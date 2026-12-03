import { BlockSmithError } from '../util/errors.js';
import type { Vec3 } from '../util/vec.js';

export interface BlockWriter {
  readonly size: Vec3;
  write(x: number, y: number, z: number, block: string): void;
  writeState(
    x: number,
    y: number,
    z: number,
    block: string,
    overrides: Record<string, string>,
  ): void;
  fillBox(block: string, a: Vec3, b: Vec3, mode: 'solid' | 'hollow' | 'outline'): void;
}

export function normalize(a: Vec3, b: Vec3): { min: Vec3; max: Vec3 } {
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

export function forEachCell(
  a: Vec3,
  b: Vec3,
  visitor: (x: number, y: number, z: number) => void,
): void {
  const { min, max } = normalize(a, b);
  for (let y = min[1]; y <= max[1]; y++) {
    for (let z = min[2]; z <= max[2]; z++) {
      for (let x = min[0]; x <= max[0]; x++) {
        visitor(x, y, z);
      }
    }
  }
}

export function fill(
  ctx: BlockWriter,
  block: string,
  a: Vec3,
  b: Vec3,
  mode: 'solid' | 'hollow' | 'outline' = 'solid',
): void {
  const { min, max } = normalize(a, b);
  forEachCell(min, max, (x, y, z) => {
    if (mode === 'solid') {
      ctx.write(x, y, z, block);
      return;
    }
    const onX = x === min[0] || x === max[0];
    const onY = y === min[1] || y === max[1];
    const onZ = z === min[2] || z === max[2];
    if (mode === 'hollow') {
      if (onX || onY || onZ) ctx.write(x, y, z, block);
      return;
    }
    const extremes = Number(onX) + Number(onY) + Number(onZ);
    if (extremes >= 2) ctx.write(x, y, z, block);
  });
}

export function line3d(ctx: BlockWriter, block: string, from: Vec3, to: Vec3): void {
  const [x0, y0, z0] = from;
  const [x1, y1, z1] = to;
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  if (steps === 0) {
    ctx.write(x0, y0, z0, block);
    return;
  }
  let last: string | null = null;
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    const z = Math.round(z0 + ((z1 - z0) * i) / steps);
    const key = `${x},${y},${z}`;
    if (key === last) continue;
    last = key;
    ctx.write(x, y, z, block);
  }
}

export function planeCircle(
  centerA: number,
  centerB: number,
  radius: number,
  hollow: boolean,
  visitor: (a: number, b: number) => void,
): void {
  if (radius < 1) throw new BlockSmithError('MACRO_PARAMS', 'Circle radius must be at least 1');
  const outer = (radius + 0.25) ** 2;
  const inner = Math.max(0, radius - 0.75) ** 2;
  for (let a = Math.floor(centerA - radius); a <= Math.ceil(centerA + radius); a++) {
    for (let b = Math.floor(centerB - radius); b <= Math.ceil(centerB + radius); b++) {
      const distance = (a - centerA) ** 2 + (b - centerB) ** 2;
      if (distance > outer) continue;
      if (hollow && distance < inner) continue;
      visitor(a, b);
    }
  }
}

export function ellipsoidShellPoint(
  dx: number,
  dy: number,
  dz: number,
  rx: number,
  ry: number,
  rz: number,
): boolean {
  return (dx / rx) ** 2 + (dy / ry) ** 2 + (dz / rz) ** 2 <= 1;
}
