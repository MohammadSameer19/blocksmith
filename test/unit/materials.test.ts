import { describe, expect, it } from 'vitest';
import {
  componentCoverage,
  computeMaterialReport,
  formatStacks,
  phaseMaterials,
  selectPartialBuild,
  shortageList,
} from '../../src/materials/report.js';
import {
  buildChargePlan,
  chargeCommands,
  ChargeLedger,
  parseClearResponse,
  refundCommands,
} from '../../src/materials/charge.js';
import {
  remapBlockState,
  remapPlan,
  substitutionCandidates,
  substitutionMap,
  suggestSubstitutions,
} from '../../src/materials/substitute.js';
import { REGISTRY, makePlan } from './helpers.js';
import type { VoxelMap } from '../../src/voxel/types.js';
import type { ComponentVoxels } from '../../src/dsl/voxelize.js';

function voxels(
  entries: Array<[string, string, 'foundation' | 'solid' | 'attached' | 'fluid' | 'clear']>,
): VoxelMap {
  const map: VoxelMap = new Map();
  for (const [key, state, phase] of entries) map.set(key, { state, phase });
  return map;
}

const REQUIRED = voxels([
  ['0,0,0', 'minecraft:stone', 'foundation'],
  ['1,0,0', 'minecraft:stone', 'foundation'],
  ['0,0,1', 'minecraft:stone', 'foundation'],
  ['1,0,1', 'minecraft:stone', 'foundation'],
  ['0,1,0', 'minecraft:oak_planks', 'solid'],
  ['1,1,0', 'minecraft:oak_planks', 'solid'],
]);

function component(id: string, map: VoxelMap): ComponentVoxels {
  return { id, voxels: map, min: [0, 0, 0], max: [1, 1, 1] };
}

describe('material report', () => {
  it('computes requirements, shortages and phase coverage', () => {
    const report = computeMaterialReport(REQUIRED, { 'minecraft:stone': 4 });
    expect(report.required).toEqual({ 'minecraft:stone': 4, 'minecraft:oak_planks': 2 });
    expect(report.available).toEqual({ 'minecraft:stone': 4 });
    expect(report.shortages).toEqual({ 'minecraft:oak_planks': 2 });
    expect(report.surplus).toEqual({});
    expect(report.requiredBlocks).toBe(6);
    expect(report.coveredBlocks).toBe(4);
    expect(report.coverage).toBeCloseTo(4 / 6);
    expect(report.completePhases).toEqual(['foundation']);
    expect(report.partialThrough).toBe('foundation');
    expect(report.totalStacks).toBe(2);
    expect(report.perPhase.map((phase) => phase.phase)).toEqual(['foundation', 'solid']);
    expect(report.perPhase[0]).toMatchObject({
      phase: 'foundation',
      requiredBlocks: 4,
      coveredBlocks: 4,
      coverage: 1,
    });
    expect(report.perPhase[1]).toMatchObject({
      phase: 'solid',
      requiredBlocks: 2,
      coveredBlocks: 0,
      coverage: 0,
    });
  });

  it('reports surplus and full coverage', () => {
    const report = computeMaterialReport(REQUIRED, {
      'minecraft:stone': 10,
      'minecraft:oak_planks': 3,
    });
    expect(report.shortages).toEqual({});
    expect(report.surplus).toEqual({ 'minecraft:stone': 6, 'minecraft:oak_planks': 1 });
    expect(report.coverage).toBe(1);
    expect(report.completePhases).toEqual(['foundation', 'solid']);
    expect(report.partialThrough).toBe('solid');
  });

  it('groups materials by phase', () => {
    const phases = phaseMaterials(REQUIRED);
    expect(phases).toEqual([
      { phase: 'foundation', items: { 'minecraft:stone': 4 }, blocks: 4 },
      { phase: 'solid', items: { 'minecraft:oak_planks': 2 }, blocks: 2 },
    ]);
  });

  it('formats shortages and stack counts', () => {
    expect(shortageList({ 'minecraft:oak_planks': 2, 'minecraft:stone': 5 })).toEqual([
      'stone x5',
      'oak planks x2',
    ]);
    expect(formatStacks(32)).toBe('32');
    expect(formatStacks(128)).toBe('128 (~2 stacks)');
  });
});

describe('component coverage and partial selection', () => {
  const components = new Map<string, ComponentVoxels>([
    [
      'foundation',
      component(
        'foundation',
        voxels([
          ['0,0,0', 'minecraft:stone', 'foundation'],
          ['1,0,0', 'minecraft:stone', 'foundation'],
          ['0,0,1', 'minecraft:stone', 'foundation'],
          ['1,0,1', 'minecraft:stone', 'foundation'],
        ]),
      ),
    ],
    [
      'walls',
      component(
        'walls',
        voxels([
          ['0,1,0', 'minecraft:oak_planks', 'solid'],
          ['1,1,0', 'minecraft:oak_planks', 'solid'],
        ]),
      ),
    ],
  ]);

  it('measures each component against the remaining inventory', () => {
    const coverage = componentCoverage(components, { 'minecraft:stone': 4 });
    expect(coverage).toEqual([
      { id: 'foundation', phase: 'foundation', requiredBlocks: 4, coveredBlocks: 4, coverage: 1 },
      { id: 'walls', phase: 'solid', requiredBlocks: 2, coveredBlocks: 0, coverage: 0 },
    ]);
  });

  it('selects a fully covered phase prefix', () => {
    const selection = selectPartialBuild(REQUIRED, components, { 'minecraft:stone': 4 });
    expect(selection.phases).toEqual(['foundation']);
    expect(selection.remainingPhases).toEqual(['solid']);
    expect(selection.componentIds).toEqual(['foundation']);
    expect(selection.remainingComponentIds).toEqual(['walls']);
    expect(selection.blocks).toBe(6);
    expect(selection.items).toEqual({ 'minecraft:stone': 4 });
  });
});

describe('survival charges', () => {
  it('caps charges at available items and sorts by count', () => {
    const plan = buildChargePlan(
      { 'minecraft:stone': 5, 'minecraft:dirt': 70, 'minecraft:oak_planks': 0 },
      { 'minecraft:stone': 3, 'minecraft:dirt': 100 },
    );
    expect(plan).toEqual({
      items: [
        { item: 'minecraft:dirt', count: 70 },
        { item: 'minecraft:stone', count: 3 },
      ],
      totalItems: 73,
    });
    expect(chargeCommands('Steve', plan)).toEqual([
      'clear Steve minecraft:dirt 70',
      'clear Steve minecraft:stone 3',
    ]);
    expect(refundCommands('Steve', plan.items)).toEqual([
      'give Steve minecraft:dirt 70',
      'give Steve minecraft:stone 3',
    ]);
  });

  it('parses /clear responses', () => {
    expect(parseClearResponse('Removed 64 items from Steve')).toEqual({
      removed: 64,
      matched: undefined,
      empty: false,
    });
    expect(parseClearResponse('Found 12 matching items on player Steve')).toEqual({
      removed: 0,
      matched: 12,
      empty: false,
    });
    expect(parseClearResponse('No items were found on player Steve')).toEqual({
      removed: 0,
      empty: true,
    });
  });

  it('verifies charges and computes refunds for unplaced items', () => {
    const verifier = new ChargeLedger({ player: 'Steve' });
    const result = verifier.verifyCharges([
      { item: 'minecraft:stone', expected: 10, raw: 'Removed 10 items from Steve' },
      { item: 'minecraft:oak_planks', expected: 4, raw: 'No items were found on player Steve' },
    ]);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([{ item: 'minecraft:oak_planks', expected: 4, removed: 0 }]);
    expect(result.charged).toEqual({ 'minecraft:stone': 10 });

    const ledger = new ChargeLedger({ player: 'Steve' });
    ledger.recordChargePlan({
      items: [
        { item: 'minecraft:stone', count: 10 },
        { item: 'minecraft:oak_planks', count: 4 },
      ],
      totalItems: 14,
    });
    ledger.recordPlacedVoxels(
      voxels([
        ['0,0,0', 'minecraft:stone', 'solid'],
        ['1,0,0', 'minecraft:stone', 'solid'],
        ['2,0,0', 'minecraft:stone', 'solid'],
        ['3,0,0', 'minecraft:stone', 'solid'],
        ['4,0,0', 'minecraft:stone', 'solid'],
        ['5,0,0', 'minecraft:stone', 'solid'],
      ]),
    );
    expect(ledger.placedItems).toEqual({ 'minecraft:stone': 6 });
    expect(ledger.refundable()).toEqual({
      'minecraft:stone': 4,
      'minecraft:oak_planks': 4,
    });
    expect(ledger.refundCommands()).toEqual([
      'give Steve minecraft:stone 4',
      'give Steve minecraft:oak_planks 4',
    ]);
  });
});

describe('material substitution', () => {
  it('suggests tone-compatible blocks that the player owns', () => {
    const candidates = substitutionCandidates('minecraft:oak_planks', {
      'minecraft:spruce_planks': 8,
      'minecraft:stone': 4,
    });
    expect(candidates[0]).toMatchObject({
      from: 'minecraft:oak_planks',
      to: 'minecraft:spruce_planks',
      kind: 'wood',
      available: 8,
    });
    expect(candidates.some((candidate) => candidate.to === 'minecraft:stone')).toBe(false);

    const suggestions = suggestSubstitutions(
      { 'minecraft:oak_planks': 5 },
      { 'minecraft:spruce_planks': 8 },
      ['minecraft:oak_planks'],
    );
    expect(suggestions).toEqual([
      expect.objectContaining({
        item: 'minecraft:oak_planks',
        shortfall: 5,
        candidates: [expect.objectContaining({ to: 'minecraft:spruce_planks' })],
      }),
    ]);
  });

  it('remaps plans and drops unsupported block-state properties', () => {
    const plan = makePlan(
      [
        { op: 'fill', block: '$wall', from: [0, 0, 0], to: [1, 0, 1] },
        { op: 'set', block: 'minecraft:oak_planks', at: [0, 1, 0] },
      ],
      { palette: { wall: 'minecraft:oak_planks' } },
    );
    const remapped = remapPlan(
      plan,
      substitutionMap([{ from: 'minecraft:oak_planks', to: 'minecraft:spruce_planks' }]),
      REGISTRY,
    );
    expect(remapped.palette.wall).toBe('minecraft:spruce_planks');
    expect(remapped.components[0]!.ops[1]).toMatchObject({ block: 'minecraft:spruce_planks' });
    expect(plan.palette.wall).toBe('minecraft:oak_planks');

    expect(
      remapBlockState(
        'minecraft:oak_stairs[facing=east,half=top]',
        'minecraft:cobblestone_stairs',
        REGISTRY,
      ),
    ).toBe('minecraft:cobblestone_stairs[facing=east,half=top]');
    expect(
      remapBlockState(
        'minecraft:oak_stairs[facing=east,half=top]',
        'minecraft:stone_bricks',
        REGISTRY,
      ),
    ).toBe('minecraft:stone_bricks');
  });
});
