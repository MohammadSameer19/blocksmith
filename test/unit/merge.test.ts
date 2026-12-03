import { describe, expect, it } from 'vitest';
import { mergeVoxels, splitBox, splitBoxes } from '../../src/voxel/merge.js';
import type { Phase } from '../../src/dsl/constants.js';
import type { VoxelMap } from '../../src/voxel/types.js';
import { expandBoxes } from './helpers.js';

function voxels(entries: Array<[string, string, Phase]>): VoxelMap {
  const map: VoxelMap = new Map();
  for (const [key, state, phase] of entries) map.set(key, { state, phase });
  return map;
}

describe('mergeVoxels', () => {
  it('merges adjacent equal-state voxels into one box and round-trips', () => {
    const map = voxels([
      ['0,0,0', 'minecraft:stone', 'solid'],
      ['1,0,0', 'minecraft:stone', 'solid'],
      ['0,0,1', 'minecraft:stone', 'solid'],
      ['1,0,1', 'minecraft:stone', 'solid'],
      ['0,1,0', 'minecraft:stone', 'solid'],
    ]);
    const boxes = mergeVoxels(map);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatchObject({
      min: [0, 0, 0],
      max: [1, 0, 1],
    });
    expect(expandBoxes(boxes).size).toBe(5);
  });

  it('does not merge different states or phases', () => {
    const map = voxels([
      ['0,0,0', 'minecraft:stone', 'solid'],
      ['1,0,0', 'minecraft:dirt', 'solid'],
      ['2,0,0', 'minecraft:stone', 'foundation'],
    ]);
    const boxes = mergeVoxels(map);
    expect(boxes).toHaveLength(3);
  });

  it('can exclude air and orders boxes by phase then position', () => {
    const map = voxels([
      ['0,2,0', 'minecraft:stone', 'solid'],
      ['0,0,0', 'minecraft:air', 'clear'],
      ['0,1,0', 'minecraft:stone', 'foundation'],
      ['1,1,0', 'minecraft:dirt', 'solid'],
    ]);
    const boxes = mergeVoxels(map, { includeAir: false });
    expect(boxes.every((box) => !box.state.endsWith('air'))).toBe(true);
    expect(boxes[0]?.phase).toBe('foundation');
    expect(boxes[1]?.phase).toBe('solid');
  });
});

describe('splitBox', () => {
  it('splits large boxes into volumes at or below the limit', () => {
    const boxes = mergeVoxels(
      voxels([
        ['0,0,0', 'minecraft:stone', 'solid'],
        ['1,0,0', 'minecraft:stone', 'solid'],
        ['2,0,0', 'minecraft:stone', 'solid'],
        ['3,0,0', 'minecraft:stone', 'solid'],
        ['4,0,0', 'minecraft:stone', 'solid'],
        ['5,0,0', 'minecraft:stone', 'solid'],
        ['6,0,0', 'minecraft:stone', 'solid'],
        ['7,0,0', 'minecraft:stone', 'solid'],
      ]),
    );
    expect(boxes).toHaveLength(1);
    const split = splitBox(boxes[0]!, 3);
    expect(split.length).toBeGreaterThan(1);
    expect(split.every((box) => box.volume <= 3)).toBe(true);
    expect(split.reduce((sum, box) => sum + box.volume, 0)).toBe(8);
  });

  it('leaves boxes that already fit untouched', () => {
    const box = mergeVoxels(voxels([['0,0,0', 'minecraft:stone', 'solid']]))[0]!;
    expect(splitBox(box, 1)).toEqual([box]);
    expect(splitBoxes([box], 0)).toEqual([box]);
  });
});
