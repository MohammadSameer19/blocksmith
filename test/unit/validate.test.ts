import { describe, expect, it } from 'vitest';
import { validatePlan, validatePlanOrThrow } from '../../src/dsl/validate.js';
import { makePlan, REGISTRY } from './helpers.js';

const OPTIONS = {
  version: '1.20.4',
  registry: REGISTRY,
  maxSize: [32, 32, 32] as [number, number, number],
  maxBlocks: 10_000,
  allowFluids: false,
};

function codes(plan: unknown): string[] {
  return validatePlan(plan, OPTIONS).issues.map((issue) => issue.code);
}

describe('validatePlan', () => {
  it('accepts a valid plan', () => {
    const result = validatePlan(
      makePlan([{ op: 'fill', block: '$wall', from: [0, 0, 0], to: [2, 1, 2] }]),
      OPTIONS,
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('rejects blocked blocks and unknown block states', () => {
    expect(
      codes(makePlan([{ op: 'set', block: 'minecraft:command_block', at: [0, 0, 0] }])),
    ).toContain('BLOCK_BLOCKED');
    expect(
      codes(
        makePlan([{ op: 'set', block: 'minecraft:stone_bricks[facing=north]', at: [0, 0, 0] }]),
      ),
    ).toContain('BLOCK_STATE');
    expect(
      codes(makePlan([{ op: 'set', block: 'minecraft:not_a_block', at: [0, 0, 0] }])),
    ).toContain('BLOCK_STATE');
  });

  it('rejects out-of-bounds coordinates and unknown roles', () => {
    expect(codes(makePlan([{ op: 'set', block: '$wall', at: [16, 0, 0] }]))).toContain(
      'OUT_OF_BOUNDS',
    );
    expect(codes(makePlan([{ op: 'set', block: '$missing', at: [0, 0, 0] }]))).toContain(
      'UNKNOWN_ROLE',
    );
  });

  it('enforces size limits, duplicate components and fluid policy', () => {
    expect(
      codes(makePlan([{ op: 'set', block: '$wall', at: [0, 0, 0] }], { size: [40, 8, 8] })),
    ).toContain('SIZE_LIMIT');

    const duplicate = makePlan([{ op: 'set', block: '$wall', at: [0, 0, 0] }]);
    duplicate.components.push(duplicate.components[0]!);
    expect(codes(duplicate)).toContain('DUPLICATE_COMPONENT');

    expect(
      codes(makePlan([{ op: 'fill', block: 'minecraft:water', from: [0, 0, 0], to: [1, 0, 1] }])),
    ).toContain('BLOCK_BLOCKED');
  });

  it('reports schema errors and throws from validatePlanOrThrow', () => {
    const invalid = validatePlan({ version: 2 }, OPTIONS);
    expect(invalid.ok).toBe(false);
    expect(invalid.issues[0]?.code).toBe('SCHEMA');
    expect(() =>
      validatePlanOrThrow(
        makePlan([{ op: 'set', block: 'minecraft:command_block', at: [0, 0, 0] }]),
        OPTIONS,
      ),
    ).toThrow(/command_block|blocked/i);
  });
});
