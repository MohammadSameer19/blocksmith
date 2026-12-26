import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Architect } from '../src/agents/architect.js';
import { generateTemplatePlan } from '../src/agents/fallback.js';
import { loadConfig } from '../src/config/index.js';
import type { BlockSmithConfig } from '../src/config/schema.js';
import { type BuildPlan } from '../src/dsl/schema.js';
import { validatePlan } from '../src/dsl/validate.js';
import { BlockRegistry } from '../src/dsl/block.js';
import { buildLlmChain, LlmChain, MockProvider } from '../src/llm/index.js';
import type { LlmRequest } from '../src/llm/types.js';
import { computeBom } from '../src/voxel/bom.js';
import { lintVoxels, type LintIssue } from '../src/voxel/lint.js';
import { errorMessage } from '../src/util/errors.js';
import type { Vec3 } from '../src/util/vec.js';

interface EvalPrompt {
  id: string;
  category: string;
  prompt: string;
}

interface PromptResult {
  id: string;
  category: string;
  prompt: string;
  ok: boolean;
  usedFallback: boolean;
  provider?: string;
  model?: string;
  attempts: number;
  durationMs: number;
  size: Vec3;
  solidBlocks: number;
  requiredItems: number;
  lintErrors: number;
  lintWarnings: number;
  schemaErrors: string[];
  lintMessages: string[];
  error?: string;
}

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === '--' ? 3 : 2),
  options: {
    config: { type: 'string' },
    mode: { type: 'string', default: 'mock' },
    provider: { type: 'string' },
    limit: { type: 'string' },
    out: { type: 'string' },
    strict: { type: 'boolean', default: false },
    'min-lint': { type: 'string', default: '0.7' },
    'min-valid': { type: 'string', default: '1' },
  },
});

const mode = values.mode ?? 'mock';
if (!['mock', 'template', 'llm'].includes(mode)) {
  throw new Error(`Unknown --mode "${mode}" (use mock, template or llm)`);
}

const config = await loadConfig({ configPath: values.config });
const registry = new BlockRegistry(config.minecraft.version);
const maxSize: Vec3 = config.build.maxSize;
const maxBlocks = config.build.maxBlocks;
const allowFluids = config.build.allowFluids;

const promptFile = JSON.parse(await readFile(resolve('eval/prompts.json'), 'utf8')) as {
  prompts: EvalPrompt[];
};
let prompts = promptFile.prompts;
if (values.limit) {
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('--limit must be a positive integer');
  prompts = prompts.slice(0, limit);
}

function templateBrief(plan: BuildPlan) {
  return {
    name: plan.meta.name,
    style: plan.meta.style ?? 'classic',
    size: plan.size,
    palette: plan.palette,
    components: plan.components.map((component) => ({
      id: component.id,
      label: component.label ?? component.id,
      phase:
        component.phase === 'fluid'
          ? 'attached'
          : component.phase === 'clear'
            ? 'foundation'
            : component.phase,
      description: `Build the ${component.label ?? component.id} component.`,
    })),
    features: [],
    notes: plan.meta.notes ?? '',
  };
}

/** A mock model that answers with deterministic template JSON, exercising the whole Architect pipeline. */
function mockChainFor(prompt: string): LlmChain {
  let plan: BuildPlan | undefined;
  const provider = new MockProvider({
    name: 'mock',
    model: 'template-fixture',
    responder: (request: LlmRequest) => {
      const schemaName = request.schemaName ?? '';
      if (schemaName === 'design_brief') {
        plan = generateTemplatePlan(prompt, { allowFluids });
        return JSON.stringify(templateBrief(plan));
      }
      if (!plan) throw new Error('Mock received a component request before the design brief');
      const id = schemaName.replace(/^(component|repair)_/, '');
      const component = plan.components.find((entry) => entry.id === id) ?? plan.components[0];
      if (!component) throw new Error(`No component "${id}" in the template plan`);
      return JSON.stringify(component);
    },
  });
  return new LlmChain([provider]);
}

function chainFor(config: BlockSmithConfig): LlmChain {
  if (mode === 'mock') return buildLlmChain({ ...config.llm, chain: ['mock'] });
  const chain = buildLlmChain({
    ...config.llm,
    chain: values.provider
      ? [values.provider as BlockSmithConfig['llm']['chain'][number]]
      : config.llm.chain,
  });
  return chain;
}

function lint(plan: BuildPlan, voxels: Parameters<typeof lintVoxels>[0]): LintIssue[] {
  return lintVoxels(voxels, plan.size, { registry });
}

const results: PromptResult[] = [];
const sharedChain = mode === 'llm' ? chainFor(config) : undefined;

for (const entry of prompts) {
  const started = Date.now();
  let result: PromptResult;
  try {
    let plan: BuildPlan;
    let usedFallback = false;
    let provider: string | undefined;
    let model: string | undefined;
    let attempts = 0;
    let schemaErrors: string[] = [];
    let durationMs = 0;

    if (mode === 'template') {
      plan = generateTemplatePlan(entry.prompt, { allowFluids });
      usedFallback = true;
      provider = 'template';
      durationMs = Date.now() - started;
      const validation = validatePlan(plan, {
        version: config.minecraft.version,
        registry,
        maxSize,
        maxBlocks,
        allowFluids,
      });
      schemaErrors = validation.errors.map((issue) => issue.message);
    } else {
      const chain = mode === 'mock' ? mockChainFor(entry.prompt) : sharedChain!;
      const architect = new Architect({
        chain,
        registry,
        maxSize,
        maxBlocks,
        allowFluids,
        repairLoops: config.build.repairLoops,
        fallbackToTemplates: config.llm.fallbackToTemplates,
      });
      const generated = await architect.generate(entry.prompt);
      durationMs = generated.durationMs;
      plan = generated.plan;
      usedFallback = generated.usedFallback;
      provider = generated.provider;
      model = generated.model;
      attempts = generated.attempts;
      schemaErrors = generated.validation?.errors.map((issue) => issue.message) ?? [];
      if (!generated.validation) {
        const validation = validatePlan(plan, {
          version: config.minecraft.version,
          registry,
          maxSize,
          maxBlocks,
          allowFluids,
        });
        schemaErrors = validation.errors.map((issue) => issue.message);
      }
    }

    const validation = validatePlan(plan, {
      version: config.minecraft.version,
      registry,
      maxSize,
      maxBlocks,
      allowFluids,
    });
    const voxels = validation.voxels ?? new Map();
    const lintIssues = lint(plan, voxels);
    const lintErrors = lintIssues.filter((issue) => issue.severity === 'error');
    const lintWarnings = lintIssues.filter((issue) => issue.severity === 'warning');
    const bom = computeBom(voxels);
    result = {
      id: entry.id,
      category: entry.category,
      prompt: entry.prompt,
      ok: validation.ok && lintErrors.length === 0,
      usedFallback,
      provider,
      model,
      attempts,
      durationMs,
      size: plan.size,
      solidBlocks: validation.stats?.solidBlocks ?? 0,
      requiredItems: Object.keys(bom.items).length,
      lintErrors: lintErrors.length,
      lintWarnings: lintWarnings.length,
      schemaErrors,
      lintMessages: lintIssues.map((issue) => `${issue.severity}:${issue.code}: ${issue.message}`),
    };
  } catch (error) {
    result = {
      id: entry.id,
      category: entry.category,
      prompt: entry.prompt,
      ok: false,
      usedFallback: false,
      attempts: 0,
      durationMs: Date.now() - started,
      size: [0, 0, 0],
      solidBlocks: 0,
      requiredItems: 0,
      lintErrors: 0,
      lintWarnings: 0,
      schemaErrors: [],
      lintMessages: [],
      error: errorMessage(error),
    };
  }
  results.push(result);
  console.log(
    `${result.ok ? 'PASS' : 'FAIL'} ${result.id.padEnd(12)} ${String(result.durationMs).padStart(6)}ms ` +
      `${result.size.join('x').padEnd(10)} ${String(result.solidBlocks).padStart(6)} blocks ` +
      `lint ${result.lintErrors}E/${result.lintWarnings}W${result.error ? ` error=${result.error}` : ''}`,
  );
}

const total = results.length;
const valid = results.filter((result) => result.schemaErrors.length === 0 && !result.error).length;
const lintClean = results.filter((result) => result.ok).length;
const fallbacks = results.filter((result) => result.usedFallback).length;
const averageMs = Math.round(
  results.reduce((sum, result) => sum + result.durationMs, 0) / Math.max(1, total),
);
const summary = {
  mode,
  providerChain: config.llm.chain,
  total,
  valid,
  lintClean,
  fallbacks,
  validRate: valid / Math.max(1, total),
  lintCleanRate: lintClean / Math.max(1, total),
  averageMs,
  totalBlocks: results.reduce((sum, result) => sum + result.solidBlocks, 0),
  results,
};

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputPath = resolve(values.out ?? join('eval', 'results', `${timestamp}.json`));
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

console.log(
  `\n${mode}: ${valid}/${total} schema-valid (${Math.round(summary.validRate * 100)}%), ` +
    `${lintClean}/${total} lint-clean (${Math.round(summary.lintCleanRate * 100)}%), ` +
    `${fallbacks} fallback(s), avg ${averageMs}ms`,
);
console.log(`Report: ${outputPath}`);

const minLint = Number(values['min-lint']);
const minValid = Number(values['min-valid']);
if (values.strict && (summary.validRate < minValid || summary.lintCleanRate < minLint)) {
  console.error(
    `Eval below thresholds: valid ${summary.validRate.toFixed(2)} >= ${minValid}, ` +
      `lint ${summary.lintCleanRate.toFixed(2)} >= ${minLint}`,
  );
  process.exitCode = 1;
}
