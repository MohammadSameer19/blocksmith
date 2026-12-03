export type Vec3 = [number, number, number];

export type Cardinal = 'north' | 'east' | 'south' | 'west';
export type Axis = 'x' | 'y' | 'z';

export const CARDINALS: readonly Cardinal[] = ['north', 'east', 'south', 'west'];

export const CARDINAL_VECTORS: Record<Cardinal, Vec3> = {
  north: [0, 0, -1],
  east: [1, 0, 0],
  south: [0, 0, 1],
  west: [-1, 0, 0],
};

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampVec(v: Vec3, max: Vec3): Vec3 {
  return [clamp(v[0], 0, max[0] - 1), clamp(v[1], 0, max[1] - 1), clamp(v[2], 0, max[2] - 1)];
}

export function normalizeBox(a: Vec3, b: Vec3): { min: Vec3; max: Vec3 } {
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

export function vkey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parseVkey(key: string): Vec3 {
  const [x, y, z] = key.split(',').map(Number);
  return [x ?? 0, y ?? 0, z ?? 0];
}

export function vecEquals(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function rotateCardinal(facing: Cardinal, steps: number): Cardinal {
  const index = CARDINALS.indexOf(facing);
  return CARDINALS[(((index + steps) % 4) + 4) % 4] as Cardinal;
}

export function oppositeCardinal(facing: Cardinal): Cardinal {
  return rotateCardinal(facing, 2);
}

/** Minecraft yaw: 0 = south, 90 = west, 180 = north, 270 = east. */
export function yawToCardinal(yaw: number): Cardinal {
  const normalized = ((yaw % 360) + 360) % 360;
  if (normalized >= 315 || normalized < 45) return 'south';
  if (normalized < 135) return 'west';
  if (normalized < 225) return 'north';
  return 'east';
}

export function cardinalToYaw(facing: Cardinal): number {
  switch (facing) {
    case 'south':
      return 0;
    case 'west':
      return 90;
    case 'north':
      return 180;
    case 'east':
      return 270;
  }
}

export function cardinalFromVector(dx: number, dz: number): Cardinal {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 'east' : 'west';
  return dz >= 0 ? 'south' : 'north';
}

export function formatVec(v: Vec3): string {
  return `${v[0]} ${v[1]} ${v[2]}`;
}

export function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}
