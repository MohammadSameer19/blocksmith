import { describe, expect, it } from 'vitest';
import {
  buildFillCommand,
  buildSetblockCommand,
  compilePlan,
  groupCommandsByPhase,
  planFootprint,
  renderCommandScript,
  transformVoxels,
} from '../../src/executor/compiler.js';
import { makePlan, voxelize } from './helpers.js';
import { vkey } from '../../src/util/vec.js';

describe('compiler', () => {
  it('compiles a plan into phase-ordered fill commands', () => {
    const plan = makePlan([{ op: 'fill', block: '$wall', from: [0, 0, 0], to: [1, 0, 1] }]);
    plan.components = [
      { id: 'top', phase: 'attached', ops: [{ op: 'set', block: '$light', at: [0, 2, 0] }] },
      plan.components[0]!,
    ];
    const result = voxelize(plan);
    const compiled = compilePlan(plan, result.voxels, { origin: [10, 64, 20] });

    expect(compiled.totalBlocks).toBe(5);
    expect(compiled.rotatedSize).toEqual([16, 16, 16]);
    expect(compiled.commands[0]?.phase).toBe('solid');
    expect(compiled.commands.at(-1)?.phase).toBe('attached');
    expect(compiled.commands[0]?.command).toBe(
      'fill 10 64 20 11 64 21 minecraft:stone_bricks replace',
    );
    expect(compiled.commands.at(-1)?.command).toBe('setblock 10 66 20 minecraft:lantern replace');
    expect(planFootprint(compiled)).toEqual({ from: [10, 64, 20], to: [25, 79, 35] });
  });

  it('rotates voxels and block states', () => {
    const plan = makePlan(
      [{ op: 'fill', block: 'minecraft:oak_stairs[facing=east]', from: [0, 0, 0], to: [1, 0, 1] }],
      { size: [4, 4, 4] },
    );
    const result = voxelize(plan);
    const rotated = transformVoxels(result.voxels, plan.size, 90);
    expect(rotated.get(vkey(3, 0, 0))?.state).toBe('minecraft:oak_stairs[facing=south]');
    expect(rotated.get(vkey(2, 0, 1))?.state).toBe('minecraft:oak_stairs[facing=south]');

    const compiled = compilePlan(plan, result.voxels, { origin: [0, 64, 0], rotation: 90 });
    expect(compiled.rotatedSize).toEqual([4, 4, 4]);
    expect(compiled.commands[0]?.command).toContain('fill 2 64 0 3 64 1 minecraft:oak_stairs');
    expect(compiled.commands[0]?.command).toContain('facing=south');
  });

  it('splits fills at the configured limit', () => {
    const plan = makePlan([{ op: 'fill', block: '$wall', from: [0, 0, 0], to: [3, 0, 0] }]);
    const result = voxelize(plan);
    const compiled = compilePlan(plan, result.voxels, { origin: [0, 64, 0], fillLimit: 2 });
    expect(compiled.commands.length).toBeGreaterThan(1);
    expect(compiled.commands.every((command) => command.volume <= 2)).toBe(true);
    expect(compiled.commands.reduce((sum, command) => sum + command.volume, 0)).toBe(4);
  });

  it('groups commands and renders a dry-run script', () => {
    const plan = makePlan([
      { op: 'fill', block: '$wall', from: [0, 0, 0], to: [1, 0, 1] },
      { op: 'set', block: '$light', at: [0, 2, 0] },
    ]);
    const result = voxelize(plan);
    const compiled = compilePlan(plan, result.voxels, { origin: [5, 70, 5] });
    const groups = groupCommandsByPhase(compiled);
    expect(groups.map((group) => group.phase)).toEqual(['solid', 'attached']);
    const script = renderCommandScript(compiled);
    expect(script).toContain('# phase: solid');
    expect(script).toContain('fill 5 70 5 6 70 6 minecraft:stone_bricks replace');
    expect(script).toContain('setblock 5 72 5 minecraft:lantern replace');
  });

  it('builds fill and setblock commands with replace control', () => {
    expect(buildFillCommand('minecraft:stone', [0, 0, 0], [1, 1, 1])).toBe(
      'fill 0 0 0 1 1 1 minecraft:stone replace',
    );
    expect(buildFillCommand('minecraft:stone', [0, 0, 0], [1, 1, 1], { replace: false })).toBe(
      'fill 0 0 0 1 1 1 minecraft:stone',
    );
    expect(buildSetblockCommand('minecraft:stone', [1, 2, 3])).toBe(
      'setblock 1 2 3 minecraft:stone replace',
    );
  });
});
