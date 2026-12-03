import { describe, expect, it } from 'vitest';
import { makePlan, stateAt, voxelize, errorMessages } from './helpers.js';

function count(result: ReturnType<typeof voxelize>, state: string): number {
  return [...result.voxels.values()].filter((voxel) => voxel.state === state).length;
}

describe('primitive ops', () => {
  it('fills solid, hollow and outline boxes', () => {
    const solid = voxelize(
      makePlan([{ op: 'fill', block: '$wall', from: [0, 0, 0], to: [1, 1, 1] }]),
    );
    expect(errorMessages(solid)).toEqual([]);
    expect(solid.voxels.size).toBe(8);

    const hollow = voxelize(
      makePlan([{ op: 'box', block: '$wall', from: [0, 0, 0], to: [2, 2, 2], hollow: true }]),
    );
    expect(hollow.voxels.size).toBe(26);
    expect(stateAt(hollow, [1, 1, 1])).toBeUndefined();

    const outline = voxelize(
      makePlan([{ op: 'fill', block: '$wall', from: [0, 0, 0], to: [2, 2, 2], mode: 'outline' }]),
    );
    expect(outline.voxels.size).toBe(20);
  });

  it('sets single blocks and draws lines', () => {
    const set = voxelize(makePlan([{ op: 'set', block: '$wall', at: [1, 2, 3] }]));
    expect(stateAt(set, [1, 2, 3])).toBe('minecraft:stone_bricks');

    const line = voxelize(
      makePlan([{ op: 'line', block: '$wall', from: [0, 0, 0], to: [3, 0, 0] }]),
    );
    expect(line.voxels.size).toBe(4);
    expect(stateAt(line, [3, 0, 0])).toBe('minecraft:stone_bricks');
  });

  it('builds circles, cylinders, ellipsoids, domes and pyramids', () => {
    const circle = voxelize(
      makePlan([{ op: 'circle', block: '$wall', center: [8, 4, 8], radius: 2 }]),
    );
    expect(circle.voxels.size).toBeGreaterThan(8);
    expect(stateAt(circle, [8, 4, 8])).toBe('minecraft:stone_bricks');
    expect(stateAt(circle, [10, 4, 8])).toBe('minecraft:stone_bricks');

    const hollowCircle = voxelize(
      makePlan([{ op: 'circle', block: '$wall', center: [8, 4, 8], radius: 2, hollow: true }]),
    );
    expect(stateAt(hollowCircle, [8, 4, 8])).toBeUndefined();

    const cylinder = voxelize(
      makePlan([{ op: 'cylinder', block: '$wall', base: [5, 2, 5], radius: 1, height: 3 }]),
    );
    expect(cylinder.voxels.size).toBe(15);
    expect(stateAt(cylinder, [5, 4, 5])).toBe('minecraft:stone_bricks');

    const ellipsoid = voxelize(
      makePlan([{ op: 'ellipsoid', block: '$wall', center: [8, 8, 8], radii: [2, 2, 2] }]),
    );
    expect(stateAt(ellipsoid, [8, 8, 8])).toBe('minecraft:stone_bricks');
    expect(stateAt(ellipsoid, [10, 10, 10])).toBeUndefined();

    const dome = voxelize(makePlan([{ op: 'dome', block: '$wall', center: [8, 2, 8], radius: 3 }]));
    expect(stateAt(dome, [8, 2, 8])).toBe('minecraft:stone_bricks');
    expect(stateAt(dome, [8, 5, 8])).toBe('minecraft:stone_bricks');

    const pyramid = voxelize(
      makePlan([{ op: 'pyramid', block: '$wall', base: [4, 1, 4], size: 5, height: 3 }]),
    );
    expect(stateAt(pyramid, [4, 1, 4])).toBe('minecraft:stone_bricks');
    expect(stateAt(pyramid, [6, 3, 6])).toBe('minecraft:stone_bricks');
    expect(stateAt(pyramid, [4, 3, 4])).toBeUndefined();
  });

  it('clears and replaces existing voxels', () => {
    const cleared = voxelize(
      makePlan([
        { op: 'fill', block: '$wall', from: [0, 0, 0], to: [2, 0, 2] },
        { op: 'clear', from: [1, 0, 1], to: [1, 0, 1] },
      ]),
    );
    expect(cleared.voxels.size).toBe(9);
    expect(stateAt(cleared, [1, 0, 1])).toBe('minecraft:air');

    const replaced = voxelize(
      makePlan([
        { op: 'fill', block: '$wall', from: [0, 0, 0], to: [2, 0, 0] },
        { op: 'replace', match: '$wall', block: '$floor', from: [0, 0, 0], to: [2, 0, 0] },
      ]),
    );
    expect(
      [...replaced.voxels.values()].every((voxel) => voxel.state === 'minecraft:oak_planks'),
    ).toBe(true);
  });

  it('repeats, mirrors and stamps ops', () => {
    const repeated = voxelize(
      makePlan([
        {
          op: 'repeat',
          count: 3,
          offset: [1, 0, 0],
          ops: [{ op: 'set', block: '$wall', at: [0, 0, 0] }],
        },
      ]),
    );
    expect(repeated.voxels.size).toBe(3);

    const mirrored = voxelize(
      makePlan([
        { op: 'mirror', axis: 'x', around: 2, ops: [{ op: 'set', block: '$wall', at: [1, 0, 0] }] },
      ]),
    );
    expect(stateAt(mirrored, [3, 0, 0])).toBe('minecraft:stone_bricks');

    const selfStamp = makePlan([
      { op: 'set', block: '$wall', at: [0, 0, 0] },
      { op: 'stamp', component: 'main', at: [0, 0, 0], rotate: 0 },
    ]);
    expect(voxelize(selfStamp).issues.some((issue) => issue.code === 'UNKNOWN_STAMP')).toBe(true);

    const stampedPlan = makePlan([{ op: 'set', block: '$wall', at: [0, 0, 0] }], {
      size: [8, 8, 8],
    });
    const source = makePlan([{ op: 'set', block: '$wall', at: [0, 0, 0] }]);
    source.components[0]!.id = 'source';
    const stamp = makePlan([{ op: 'stamp', component: 'source', at: [5, 2, 5], rotate: 90 }], {
      size: [8, 8, 8],
    });
    stampedPlan.components = [source.components[0]!, stamp.components[0]!];
    const result = voxelize(stampedPlan);
    expect(stateAt(result, [5, 2, 5])).toBe('minecraft:stone_bricks');
  });
});

describe('macros', () => {
  it('places two-block doors and beds', () => {
    const door = voxelize(
      makePlan([{ op: 'door', block: '$door', at: [2, 1, 2], facing: 'north', hinge: 'right' }]),
    );
    expect(stateAt(door, [2, 1, 2])).toContain('half=lower');
    expect(stateAt(door, [2, 2, 2])).toContain('half=upper');
    expect(stateAt(door, [2, 1, 2])).toContain('facing=north');
    expect(stateAt(door, [2, 1, 2])).toContain('hinge=right');

    const bed = voxelize(
      makePlan([{ op: 'bed', block: 'minecraft:red_bed', at: [3, 1, 3], facing: 'south' }]),
    );
    expect(stateAt(bed, [3, 1, 3])).toContain('part=foot');
    expect(stateAt(bed, [3, 1, 4])).toContain('part=head');
  });

  it('places window rows, roofs and battlements', () => {
    const windows = voxelize(
      makePlan([
        {
          op: 'window_row',
          block: '$glass',
          from: [0, 2, 1],
          to: [6, 2, 1],
          spacing: 2,
          height: 2,
        },
      ]),
    );
    expect(windows.voxels.size).toBe(8);

    const gable = voxelize(
      makePlan([{ op: 'gable_roof', block: '$roof', from: [2, 4, 2], to: [2, 4, 6] }]),
    );
    expect(gable.voxels.size).toBe(9);
    expect(stateAt(gable, [2, 4, 2])).toBe('minecraft:dark_oak_stairs');
    expect(stateAt(gable, [2, 6, 4])).toBe('minecraft:dark_oak_stairs');

    const hip = voxelize(
      makePlan([{ op: 'hip_roof', block: '$roof', from: [2, 4, 2], to: [6, 4, 4] }]),
    );
    expect(hip.voxels.size).toBe(18);

    const flat = voxelize(
      makePlan([
        {
          op: 'flat_roof_with_parapet',
          block: '$wall',
          parapet: '$wall',
          from: [1, 3, 1],
          to: [3, 3, 3],
        },
      ]),
    );
    expect(flat.voxels.size).toBe(18);

    const battlements = voxelize(
      makePlan([
        {
          op: 'battlements',
          block: '$wall',
          from: [1, 3, 1],
          to: [3, 3, 3],
          height: 1,
          spacing: 2,
        },
      ]),
    );
    expect(battlements.voxels.size).toBe(4);
  });

  it('places stairs, spiral stairs, arches and columns', () => {
    const stairs = voxelize(
      makePlan([
        { op: 'stairs_run', block: '$stair', from: [1, 1, 1], steps: 4, direction: 'east' },
      ]),
    );
    expect(stairs.voxels.size).toBe(4);
    expect(stateAt(stairs, [4, 4, 1])).toContain('facing=east');

    const spiral = voxelize(
      makePlan([
        {
          op: 'spiral_stairs',
          block: '$stair',
          center: [8, 1, 8],
          radius: 2,
          height: 4,
          pillar: '$wall',
        },
      ]),
    );
    expect(spiral.voxels.size).toBe(8);
    expect(stateAt(spiral, [8, 1, 8])).toBe('minecraft:stone_bricks');

    const arch = voxelize(
      makePlan([{ op: 'arch', block: '$wall', at: [2, 1, 2], width: 3, height: 2 }]),
    );
    expect(arch.voxels.size).toBe(9);
    expect(stateAt(arch, [3, 2, 2])).toBe('minecraft:stone_bricks');

    const column = voxelize(
      makePlan([
        {
          op: 'column',
          block: '$wall',
          at: [2, 1, 2],
          height: 4,
          base: 'minecraft:stone',
          capital: 'minecraft:chiseled_stone_bricks',
        },
      ]),
    );
    expect(stateAt(column, [2, 1, 2])).toBe('minecraft:stone');
    expect(stateAt(column, [2, 4, 2])).toBe('minecraft:chiseled_stone_bricks');
  });

  it('places fences, floor patterns, chimneys and balconies', () => {
    const fence = voxelize(
      makePlan([{ op: 'fence_line', block: '$fence', from: [0, 1, 0], to: [4, 1, 0] }]),
    );
    expect(fence.voxels.size).toBe(5);

    const floor = voxelize(
      makePlan([
        {
          op: 'floor_pattern',
          blocks: ['$floor', '$wall'],
          from: [0, 0, 0],
          to: [2, 0, 2],
          pattern: 'checker',
        },
      ]),
    );
    expect(count(floor, 'minecraft:oak_planks')).toBe(5);
    expect(count(floor, 'minecraft:stone_bricks')).toBe(4);

    const chimney = voxelize(
      makePlan([
        { op: 'chimney', block: '$wall', at: [2, 2, 2], height: 3, cap: 'minecraft:stone' },
      ]),
    );
    expect(chimney.voxels.size).toBe(3);
    expect(stateAt(chimney, [2, 4, 2])).toBe('minecraft:stone');

    const balcony = voxelize(
      makePlan([
        {
          op: 'balcony',
          block: '$floor',
          at: [5, 5, 5],
          width: 3,
          depth: 2,
          facing: 'north',
          rail: '$fence',
        },
      ]),
    );
    expect(balcony.voxels.size).toBe(11);
    expect(stateAt(balcony, [5, 5, 4])).toBe('minecraft:oak_planks');
    expect(stateAt(balcony, [4, 6, 4])).toBe('minecraft:oak_fence');
  });
});
