import { z } from 'zod';
import type { BuildPlan } from '../dsl/schema.js';
import type { BlockRegistry } from '../dsl/block.js';
import type { VoxelMap } from '../voxel/types.js';
import { lintVoxels, summarizeLint, type LintIssue } from '../voxel/lint.js';
import { summarizeVoxels } from '../voxel/ascii.js';
import { generateStructured } from '../llm/structured.js';
import type { LlmChain } from '../llm/chain.js';
import type { Vec3 } from '../util/vec.js';
import { criticSystemPrompt } from './prompts.js';
import { errorMessage } from '../util/errors.js';
import type { Logger } from '../util/logger.js';

export const CritiqueSchema = z.object({
  summary: z.string().max(800),
  suggestions: z
    .array(
      z.object({
        component: z.string().max(80),
        issue: z.string().max(300),
        change: z.string().max(500),
      }),
    )
    .max(4),
});

export type Critique = z.infer<typeof CritiqueSchema>;

export interface CriticOptions {
  registry: BlockRegistry;
  chain?: LlmChain;
  enableLlm?: boolean;
  logger?: Logger;
}

export interface CriticResult {
  issues: LintIssue[];
  critique?: Critique;
  summary: string;
  llmUsed: boolean;
  warnings: string[];
}

export class Critic {
  private readonly options: CriticOptions;

  constructor(options: CriticOptions) {
    this.options = options;
  }

  /** Deterministic checks first; the LLM only adds style suggestions on capable models. */
  async review(
    plan: BuildPlan,
    voxels: VoxelMap,
    options: { signal?: AbortSignal } = {},
  ): Promise<CriticResult> {
    const issues = lintVoxels(voxels, plan.size as Vec3, {
      registry: this.options.registry,
    });
    const warnings: string[] = [];
    const baseSummary = summarizeLint(issues);
    if (this.options.enableLlm === false || !this.options.chain) {
      return { issues, summary: baseSummary, llmUsed: false, warnings };
    }
    const large = this.options.chain.providers.some((provider) => provider.capability === 'large');
    if (!large) {
      warnings.push('Skipped the LLM critique: no large-capability model is configured.');
      return { issues, summary: baseSummary, llmUsed: false, warnings };
    }
    try {
      const result = await generateStructured({
        chain: this.options.chain,
        schema: CritiqueSchema,
        schemaName: 'critique',
        system: criticSystemPrompt(),
        user: `PLAN SUMMARY:\n${this.describePlan(plan)}\n\nDETERMINISTIC LINT:\n${
          issues.length > 0
            ? issues
                .map((issue) => `- [${issue.severity}] ${issue.code}: ${issue.message}`)
                .join('\n')
            : '(clean)'
        }\n\nVOXEL SUMMARY:\n${summarizeVoxels(voxels, plan.size as Vec3)}\n\nSuggest concrete improvements that make the build more attractive and usable without breaking the palette or limits.`,
        maxRetries: 1,
        maxTokens: 900,
        signal: options.signal,
      });
      const filtered = result.data.suggestions.filter((suggestion) =>
        plan.components.some((component) => component.id === suggestion.component),
      );
      return {
        issues,
        critique: { ...result.data, suggestions: filtered },
        summary: `${baseSummary}; ${result.data.summary}`.slice(0, 1200),
        llmUsed: true,
        warnings,
      };
    } catch (error) {
      warnings.push(`LLM critique failed: ${errorMessage(error)}`);
      return { issues, summary: baseSummary, llmUsed: false, warnings };
    }
  }

  private describePlan(plan: BuildPlan): string {
    return [
      `name: ${plan.meta.name}`,
      `style: ${plan.meta.style ?? 'unspecified'}`,
      `size: ${plan.size.join('x')}`,
      `palette: ${Object.entries(plan.palette)
        .map(([role, block]) => `${role}=${block}`)
        .join(', ')}`,
      `components: ${plan.components
        .map((component) => `${component.id}[${component.phase}] (${component.ops.length} ops)`)
        .join(', ')}`,
    ].join('\n');
  }
}
