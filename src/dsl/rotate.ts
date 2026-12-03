import { BlockSmithError } from '../util/errors.js';
import type { Rotation } from '../dsl/constants.js';
import { CARDINALS, type Axis, type Cardinal, type Vec3 } from '../util/vec.js';
import { formatBlockSpec, parseBlockState } from '../dsl/block.js';

export function rotatedSize(size: Vec3, rotation: Rotation): Vec3 {
  return rotation === 90 || rotation === 270
    ? [size[2], size[1], size[0]]
    : [size[0], size[1], size[2]];
}

/**
 * Rotate a plan-space coordinate clockwise (viewed from above).
 * x is east, z is south. Rotation is around the centre of the box.
 */
export function rotatePoint(point: Vec3, size: Vec3, rotation: Rotation): Vec3 {
  const [x, y, z] = point;
  switch (rotation) {
    case 0:
      return [x, y, z];
    case 90:
      return [size[2] - 1 - z, y, x];
    case 180:
      return [size[0] - 1 - x, y, size[2] - 1 - z];
    case 270:
      return [z, y, size[0] - 1 - x];
  }
}

export function mirrorPoint(point: Vec3, axis: Axis, around: number): Vec3 {
  const [x, y, z] = point;
  if (axis === 'x') return [2 * around - x, y, z];
  if (axis === 'z') return [x, y, 2 * around - z];
  return [x, y, z];
}

function rotateFacing(facing: Cardinal, steps: number): Cardinal {
  const index = CARDINALS.indexOf(facing);
  return CARDINALS[(((index + steps) % 4) + 4) % 4] as Cardinal;
}

function mirrorFacing(facing: Cardinal, axis: Axis): Cardinal {
  if (axis === 'x') {
    if (facing === 'east') return 'west';
    if (facing === 'west') return 'east';
    return facing;
  }
  if (facing === 'north') return 'south';
  if (facing === 'south') return 'north';
  return facing;
}

function flipLeftRight(value: string): string {
  return value.replace('left', '__TMP__').replace('right', 'left').replace('__TMP__', 'right');
}

export function rotateBlockState(raw: string, rotation: Rotation): string {
  if (rotation === 0) return raw;
  const steps = rotation / 90;
  const { id, props } = parseBlockState(raw);
  const next = { ...props };
  if (next.facing && CARDINALS.includes(next.facing as Cardinal)) {
    next.facing = rotateFacing(next.facing as Cardinal, steps);
  }
  if (next.axis === 'x' || next.axis === 'z') {
    if (steps % 2 === 1) next.axis = next.axis === 'x' ? 'z' : 'x';
  }
  if (next.rotation !== undefined) {
    const value = Number(next.rotation);
    if (Number.isInteger(value)) next.rotation = String((value + 4 * steps) % 16);
  }
  return formatBlockSpec(id, next);
}

/**
 * Mirrors a block state. Per the plan, stair shape and door hinge flip on
 * mirroring, not on rotation. Fence/wall connections are recomputed by the
 * game and are not stored in the plan.
 */
export function mirrorBlockState(raw: string, axis: Axis): string {
  const { id, props } = parseBlockState(raw);
  const next = { ...props };
  if (next.facing && CARDINALS.includes(next.facing as Cardinal)) {
    next.facing = mirrorFacing(next.facing as Cardinal, axis);
  }
  if (next.shape && next.shape.includes('left')) next.shape = flipLeftRight(next.shape);
  else if (next.shape && next.shape.includes('right')) next.shape = flipLeftRight(next.shape);
  if (next.hinge) next.hinge = next.hinge === 'left' ? 'right' : 'left';
  if (next.rotation !== undefined) {
    const value = Number(next.rotation);
    if (Number.isInteger(value)) {
      next.rotation = String(axis === 'x' ? (16 - value) % 16 : (8 - value + 16) % 16);
    }
  }
  return formatBlockSpec(id, next);
}

export function applyRotationToState(raw: string, rotation: Rotation): string {
  return rotateBlockState(raw, rotation);
}

export function applyMirrorToState(raw: string, axis: Axis): string {
  return mirrorBlockState(raw, axis);
}

export function transformState(
  raw: string,
  options: { rotation?: Rotation; mirror?: Axis },
): string {
  let state = raw;
  if (options.mirror) state = mirrorBlockState(state, options.mirror);
  if (options.rotation) state = rotateBlockState(state, options.rotation);
  return state;
}

export function rotatePosition(point: Vec3, size: Vec3, rotation: Rotation): Vec3 {
  const rotated = rotatePoint(point, size, rotation);
  if (rotated.some((value) => !Number.isInteger(value) || value < 0)) {
    throw new BlockSmithError(
      'ROTATION_ERROR',
      `Rotation produced an invalid coordinate ${rotated}`,
    );
  }
  return rotated;
}
