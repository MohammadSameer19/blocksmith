import { describe, expect, it } from 'vitest';
import { compilePlan } from '../../src/executor/compiler.js';
import { sampleCompiled, statesMatch } from '../../src/executor/verify.js';
import { makePlan, voxelize } from './helpers.js';

describe('verification', () => {
  it('samples compiled commands in world coordinates, excluding air', () => {
    const plan = makePlan([
      { op: 'fill', block: '$wall', from: [0, 0, 0], to: [1, 1, 1] },
      { op: 'clear', from: [0, 2, 0], to: [0, 2, 0] },
    ]);
    const result = voxelize(plan);
    const compiled = compilePlan(plan, result.voxels, { origin: [100, 64, -20] });
    const samples = sampleCompiled(compiled.commands, 50);

    expect(samples).toHaveLength(8);
    expect(samples.every((sample) => sample.position[0] >= 100)).toBe(true);
    expect(samples.every((sample) => sample.position[1] >= 64)).toBe(true);
    expect(samples.every((sample) => sample.position[2] >= -20)).toBe(true);
    expect(samples.some((sample) => sample.expected.endsWith('air'))).toBe(false);
  });

  it('compares expected properties against observed defaults', () => {
    expect(
      statesMatch(
        'minecraft:oak_stairs[facing=east,half=bottom,shape=straight]',
        'minecraft:oak_stairs[facing=east]',
      ),
    ).toBe(true);
    expect(
      statesMatch('minecraft:oak_stairs[facing=west]', 'minecraft:oak_stairs[facing=east]'),
    ).toBe(false);
    expect(statesMatch(null, 'minecraft:stone')).toBe(false);
  });
});
