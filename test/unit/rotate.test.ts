import { describe, expect, it } from 'vitest';
import {
  mirrorBlockState,
  mirrorPoint,
  rotateBlockState,
  rotatePoint,
  rotatedSize,
} from '../../src/dsl/rotate.js';
import { yawToCardinal } from '../../src/util/vec.js';

describe('rotation geometry', () => {
  it('rotates points clockwise around the box centre', () => {
    const size: [number, number, number] = [3, 4, 5];
    expect(rotatePoint([0, 1, 0], size, 0)).toEqual([0, 1, 0]);
    expect(rotatePoint([0, 1, 0], size, 90)).toEqual([4, 1, 0]);
    expect(rotatePoint([2, 1, 4], size, 90)).toEqual([0, 1, 2]);
    expect(rotatePoint([0, 1, 0], size, 180)).toEqual([2, 1, 4]);
    expect(rotatePoint([0, 1, 0], size, 270)).toEqual([0, 1, 2]);
  });

  it('swaps width and depth for quarter turns', () => {
    expect(rotatedSize([3, 4, 5], 0)).toEqual([3, 4, 5]);
    expect(rotatedSize([3, 4, 5], 90)).toEqual([5, 4, 3]);
    expect(rotatedSize([3, 4, 5], 180)).toEqual([3, 4, 5]);
    expect(rotatedSize([3, 4, 5], 270)).toEqual([5, 4, 3]);
  });

  it('mirrors points on either axis', () => {
    expect(mirrorPoint([1, 2, 3], 'x', 4)).toEqual([7, 2, 3]);
    expect(mirrorPoint([1, 2, 3], 'z', 4)).toEqual([1, 2, 5]);
    expect(mirrorPoint([1, 2, 3], 'y', 4)).toEqual([1, 2, 3]);
  });
});

describe('block state transforms', () => {
  it('rotates facings, axes and rotation properties', () => {
    expect(
      rotateBlockState('minecraft:oak_stairs[facing=east,half=bottom,shape=straight]', 90),
    ).toBe('minecraft:oak_stairs[facing=south,half=bottom,shape=straight]');
    expect(rotateBlockState('minecraft:oak_stairs[facing=east]', 180)).toBe(
      'minecraft:oak_stairs[facing=west]',
    );
    expect(rotateBlockState('minecraft:oak_log[axis=x]', 90)).toBe('minecraft:oak_log[axis=z]');
    expect(rotateBlockState('minecraft:oak_log[axis=z]', 180)).toBe('minecraft:oak_log[axis=z]');
    expect(rotateBlockState('minecraft:oak_log[axis=x]', 270)).toBe('minecraft:oak_log[axis=z]');
    expect(rotateBlockState('minecraft:oak_sign[rotation=3]', 90)).toBe(
      'minecraft:oak_sign[rotation=7]',
    );
    expect(rotateBlockState('minecraft:oak_sign[rotation=15]', 90)).toBe(
      'minecraft:oak_sign[rotation=3]',
    );
  });

  it('mirrors facings, stair shapes, hinges and rotation', () => {
    expect(mirrorBlockState('minecraft:oak_stairs[facing=east,shape=outer_left]', 'x')).toBe(
      'minecraft:oak_stairs[facing=west,shape=outer_right]',
    );
    expect(mirrorBlockState('minecraft:oak_stairs[facing=north,shape=inner_right]', 'z')).toBe(
      'minecraft:oak_stairs[facing=south,shape=inner_left]',
    );
    expect(mirrorBlockState('minecraft:oak_door[facing=north,hinge=left,half=lower]', 'z')).toBe(
      'minecraft:oak_door[facing=south,half=lower,hinge=right]',
    );
    expect(mirrorBlockState('minecraft:oak_sign[rotation=3]', 'x')).toBe(
      'minecraft:oak_sign[rotation=13]',
    );
  });
});

describe('facing helpers', () => {
  it('maps Minecraft yaw to cardinal directions', () => {
    expect(yawToCardinal(0)).toBe('south');
    expect(yawToCardinal(90)).toBe('west');
    expect(yawToCardinal(180)).toBe('north');
    expect(yawToCardinal(270)).toBe('east');
    expect(yawToCardinal(-90)).toBe('east');
    expect(yawToCardinal(360)).toBe('south');
  });
});
