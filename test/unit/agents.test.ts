import { describe, expect, it } from 'vitest';
import { Architect } from '../../src/agents/architect.js';
import {
  generateTemplatePlan,
  selectTemplate,
  templateDescription,
} from '../../src/agents/fallback.js';
import { BuildPlanSchema } from '../../src/dsl/schema.js';
import { validatePlan } from '../../src/dsl/validate.js';
import { REGISTRY } from './helpers.js';

const VALIDATE_OPTIONS = {
  version: '1.20.4',
  registry: REGISTRY,
  maxSize: [64, 64, 64] as [number, number, number],
  maxBlocks: 50_000,
  allowFluids: false,
};

describe('template fallback', () => {
  it('selects a template from natural language', () => {
    expect(selectTemplate('a cozy oak cottage')).toBe('house');
    expect(selectTemplate('a tall watchtower')).toBe('tower');
    expect(selectTemplate('a bridge over the river')).toBe('bridge');
    expect(selectTemplate('a castle wall')).toBe('wall');
    expect(selectTemplate('an underground bunker')).toBe('bunker');
    expect(selectTemplate('a carrot farm')).toBe('farm');
    expect(selectTemplate('a fountain plaza')).toBe('fountain');
    expect(selectTemplate('something unusual')).toBe('house');
  });

  it('generates schema-valid, buildable plans for every template', () => {
    const prompts: Array<[string, string]> = [
      ['a small oak cottage', 'Cottage'],
      ['a tall stone watchtower', 'Watchtower'],
      ['a stone bridge', 'Stone Bridge'],
      ['a defensive wall', 'Castle Wall'],
      ['an underground bunker', 'Reinforced Bunker'],
      ['a wheat farm', 'Farm Plot'],
      ['a town fountain', 'Town Fountain'],
    ];
    for (const [prompt, name] of prompts) {
      const plan = generateTemplatePlan(prompt);
      expect(() => BuildPlanSchema.parse(plan)).not.toThrow();
      expect(plan.meta.name).toBe(name);
      const result = validatePlan(plan, VALIDATE_OPTIONS);
      expect(
        result.errors,
        `${name}: ${result.errors.map((issue) => issue.message).join('; ')}`,
      ).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.stats?.solidBlocks ?? 0).toBeGreaterThan(0);
    }
  });

  it('uses glass instead of water when fluids are disabled', () => {
    const plan = generateTemplatePlan('a town fountain');
    expect(Object.values(plan.palette)).not.toContain('minecraft:water');
    expect(Object.values(plan.palette)).toContain('minecraft:blue_stained_glass');
    expect(validatePlan(plan, VALIDATE_OPTIONS).ok).toBe(true);

    const withFluids = generateTemplatePlan('a town fountain', { allowFluids: true });
    expect(Object.values(withFluids.palette)).toContain('minecraft:water');
  });

  it('describes templates', () => {
    expect(templateDescription('a stone tower')).toMatch(/tower/i);
  });
});

describe('Architect fallback', () => {
  it('returns a deterministic template when no chain is configured', async () => {
    const architect = new Architect({
      registry: REGISTRY,
      maxSize: [64, 64, 64],
      maxBlocks: 50_000,
      allowFluids: false,
    });
    const result = await architect.generate('a small spruce cabin');
    expect(result.usedFallback).toBe(true);
    expect(result.warnings.some((warning) => /deterministic template/i.test(warning))).toBe(true);
    expect(result.plan.meta.name).toBe('Cottage');
    expect(result.validation?.ok).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('falls back when every provider is unavailable', async () => {
    const { MockProvider } = await import('../../src/llm/mock.js');
    const { LlmChain } = await import('../../src/llm/chain.js');
    const architect = new Architect({
      chain: new LlmChain([new MockProvider({ name: 'offline', available: false })]),
      registry: REGISTRY,
      maxSize: [64, 64, 64],
      maxBlocks: 50_000,
      allowFluids: false,
    });
    const result = await architect.generate('a bridge');
    expect(result.usedFallback).toBe(true);
    expect(result.plan.meta.name).toBe('Stone Bridge');
  });
});
