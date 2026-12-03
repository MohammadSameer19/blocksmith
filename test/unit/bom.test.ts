import { describe, expect, it } from 'vitest';
import {
  blockToItem,
  computeBom,
  displayItem,
  formatBom,
  loadAliases,
} from '../../src/voxel/bom.js';
import type { VoxelMap } from '../../src/voxel/types.js';

const aliases = loadAliases();

function voxels(entries: Array<[string, string]>): VoxelMap {
  const map: VoxelMap = new Map();
  for (const [key, state] of entries) map.set(key, { state, phase: 'solid' });
  return map;
}

describe('blockToItem', () => {
  it('maps block states to the items a player must hold', () => {
    expect(blockToItem('minecraft:oak_door[facing=north,half=lower]', aliases)).toEqual({
      item: 'minecraft:oak_door',
      multiplier: 0.5,
    });
    expect(blockToItem('minecraft:red_bed[facing=south,part=head]', aliases)).toEqual({
      item: 'minecraft:red_bed',
      multiplier: 0.5,
    });
    expect(blockToItem('minecraft:wall_torch[facing=east]', aliases)).toEqual({
      item: 'minecraft:torch',
      multiplier: 1,
    });
    expect(blockToItem('minecraft:farmland[moisture=7]', aliases)).toEqual({
      item: 'minecraft:dirt',
      multiplier: 1,
    });
    expect(blockToItem('minecraft:water[level=0]', aliases)).toEqual({
      item: 'minecraft:water_bucket',
      multiplier: 1,
    });
  });

  it('ignores air and non-item blocks', () => {
    expect(blockToItem('minecraft:air', aliases).item).toBeNull();
    expect(blockToItem('minecraft:cave_air', aliases).item).toBeNull();
    expect(blockToItem('minecraft:barrier', aliases).item).toBeNull();
    expect(blockToItem('minecraft:bubble_column', aliases).item).toBeNull();
  });
});

describe('computeBom', () => {
  it('aggregates duplicate states and rounds partial items up', () => {
    const bom = computeBom(
      voxels([
        ['0,0,0', 'minecraft:oak_door[facing=north,half=lower]'],
        ['0,1,0', 'minecraft:oak_door[facing=north,half=upper]'],
        ['1,0,0', 'minecraft:stone'],
        ['2,0,0', 'minecraft:stone'],
        ['3,0,0', 'minecraft:air'],
      ]),
      aliases,
    );
    expect(bom.items).toEqual({
      'minecraft:stone': 2,
      'minecraft:oak_door': 1,
    });
    expect(bom.totalBlocks).toBe(4);
    expect(bom.totalItems).toBe(3);
    expect(bom.stacks).toEqual({ 'minecraft:stone': 1, 'minecraft:oak_door': 1 });
  });

  it('sorts by quantity and formats lines', () => {
    const bom = computeBom(
      voxels([
        ['0,0,0', 'minecraft:stone'],
        ['1,0,0', 'minecraft:stone'],
        ['2,0,0', 'minecraft:oak_planks'],
      ]),
      aliases,
    );
    expect(Object.keys(bom.items)).toEqual(['minecraft:stone', 'minecraft:oak_planks']);
    expect(formatBom(bom)).toEqual(['stone x2', 'oak planks x1']);
    expect(displayItem('minecraft:dark_oak_stairs')).toBe('dark oak stairs');
  });
});
