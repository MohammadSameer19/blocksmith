import { z } from 'zod';
import type { BuildPlan } from '../dsl/schema.js';
import type { Phase } from '../dsl/constants.js';
import type { VoxelMap } from '../voxel/types.js';
import type { ComponentVoxels } from '../dsl/voxelize.js';
import {
  computeMaterialReport,
  componentCoverage,
  formatStacks,
  selectPartialBuild,
  shortageList,
  type ComponentCoverage,
  type MaterialReport,
} from '../materials/report.js';
import {
  suggestSubstitutions,
  type ShortageSubstitution,
  type SubstitutionCandidate,
} from '../materials/substitute.js';
import {
  buildSourcingContext,
  deterministicShoppingAdvice,
  itemName,
  sourcingVersionWarning,
  type SourcingContext,
} from '../materials/sourcing.js';
import {
  formatScaleSuggestion,
  isOptionalComponent,
  suggestScale,
  type ScaleSuggestion,
} from '../materials/scale.js';
import { RecipeResolver, loadSourcing } from '../materials/recipes.js';
import { generateStructured } from '../llm/structured.js';
import type { LlmChain } from '../llm/chain.js';
import { quartermasterSystemPrompt } from './prompts.js';
import { errorMessage } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import type { BlockRegistry } from '../dsl/block.js';

export const QuartermasterAdviceSchema = z.object({
  message: z.string().min(1).max(2000),
  chosenSubstitutions: z
    .array(z.object({ from: z.string().max(120), to: z.string().max(120) }))
    .max(20)
    .default([]),
  selectedOption: z.string().max(40).nullable().default(null),
});

export type QuartermasterAdvice = z.infer<typeof QuartermasterAdviceSchema>;

export const ShoppingAdviceSchema = z.object({
  message: z.string().min(1).max(2200),
});

export interface QuartermasterOption {
  id: string;
  kind: 'gather' | 'substitute' | 'scale' | 'partial' | 'mixed';
  title: string;
  description: string;
  substitutions?: Array<{ from: string; to: string }>;
  componentIds?: string[];
  scaleFactor?: number;
}

export interface QuartermasterAssessment {
  report: MaterialReport;
  componentCoverage: ComponentCoverage[];
  substitutions: ShortageSubstitution[];
  sourcing: SourcingContext;
  scale?: ScaleSuggestion;
  partial: ReturnType<typeof selectPartialBuild>;
  options: QuartermasterOption[];
  warnings: string[];
}

export interface QuartermasterOptions {
  registry: BlockRegistry;
  chain?: LlmChain;
  version: string;
  logger?: Logger;
  enableLlm?: boolean;
}

export class Quartermaster {
  readonly options: QuartermasterOptions;
  private readonly resolver: RecipeResolver;

  constructor(options: QuartermasterOptions) {
    this.options = options;
    this.resolver = new RecipeResolver(options.version, loadSourcing());
  }

  assess(
    plan: BuildPlan,
    voxels: VoxelMap,
    components: Map<string, ComponentVoxels>,
    available: Record<string, number>,
  ): QuartermasterAssessment {
    const report = computeMaterialReport(voxels, available);
    const coverage = componentCoverage(components, available);
    const missingStates = Object.values(plan.palette).filter((spec) => {
      if (spec.startsWith('$')) return false;
      const id = spec.includes(':') ? spec : `minecraft:${spec}`;
      return Object.keys(report.shortages).some((item) => id === item || id.startsWith(`${item}[`));
    });
    const substitutions = suggestSubstitutions(report.shortages, report.available, missingStates, {
      limit: 4,
    });
    const sourcing = buildSourcingContext(report.required, report.available, this.resolver);
    const scale =
      report.coverage < 1 ? suggestScale(report, plan.size as [number, number, number]) : undefined;
    const partial = selectPartialBuild(voxels, components, available);
    const options = this.buildOptions(report, substitutions, scale, partial, components);
    const warnings: string[] = [];
    const versionWarning = sourcingVersionWarning(this.resolver.sourcing, this.options.version);
    if (versionWarning) warnings.push(versionWarning);
    return {
      report,
      componentCoverage: coverage,
      substitutions,
      sourcing,
      ...(scale ? { scale } : {}),
      partial,
      options,
      warnings,
    };
  }

  private buildOptions(
    report: MaterialReport,
    substitutions: ShortageSubstitution[],
    scale: ScaleSuggestion | undefined,
    partial: ReturnType<typeof selectPartialBuild>,
    components: Map<string, ComponentVoxels>,
  ): QuartermasterOption[] {
    const options: QuartermasterOption[] = [];
    const shortageText = shortageList(report.shortages, 5).join(', ');
    if (Object.keys(report.shortages).length > 0) {
      options.push({
        id: '1',
        kind: 'gather',
        title: 'Gather the missing materials',
        description: `Collect ${shortageText || 'the missing items'}. Use !shop for a grounded gathering list.`,
      });
    }
    const picks = substitutions
      .map((entry) => entry.candidates[0])
      .filter((candidate): candidate is SubstitutionCandidate => Boolean(candidate));
    if (picks.length > 0) {
      options.push({
        id: String(options.length + 1),
        kind: 'substitute',
        title: 'Substitute materials you already have',
        description: picks
          .map(
            (candidate) =>
              `${itemName(candidate.from)} → ${itemName(candidate.to)} (${candidate.available} available)`,
          )
          .join('; '),
        substitutions: picks.map((candidate) => ({ from: candidate.from, to: candidate.to })),
      });
    }
    if (scale) {
      options.push({
        id: String(options.length + 1),
        kind: 'scale',
        title: 'Build a smaller version',
        description: `${formatScaleSuggestion(scale)}. The Architect will regenerate at the reduced size.`,
        scaleFactor: scale.factor,
      });
    }
    if (partial.remainingPhases.length > 0 || partial.remainingComponentIds.length > 0) {
      const selected = [...components.values()]
        .filter((component) =>
          partial.phases.includes(component.voxels.values().next().value?.phase ?? 'solid'),
        )
        .map((component) => component.id);
      options.push({
        id: String(options.length + 1),
        kind: 'partial',
        title: 'Build the covered part now',
        description: `Build ${partial.phases.join(' + ') || 'the included components'} now and continue later. Covered components: ${
          selected.slice(0, 6).join(', ') || 'foundation and shell'
        }.`,
        componentIds: selected,
      });
    }
    if (picks.length > 0 && Object.keys(report.shortages).length > picks.length) {
      options.push({
        id: String(options.length + 1),
        kind: 'mixed',
        title: 'Substitute some and gather the rest',
        description:
          'Apply the substitutions that are available and gather only the remaining items.',
        substitutions: picks.map((candidate) => ({ from: candidate.from, to: candidate.to })),
      });
    }
    return options;
  }

  async advise(
    plan: BuildPlan,
    assessment: QuartermasterAssessment,
    options: { signal?: AbortSignal; request?: string } = {},
  ): Promise<{ advice: QuartermasterAdvice; llmUsed: boolean; warnings: string[] }> {
    const warnings: string[] = [];
    if (this.options.enableLlm === false || !this.options.chain) {
      return {
        advice: this.deterministicAdvice(assessment),
        llmUsed: false,
        warnings,
      };
    }
    const available = await this.options.chain.available();
    if (available.length === 0) {
      return { advice: this.deterministicAdvice(assessment), llmUsed: false, warnings };
    }
    try {
      const facts = {
        designStyle: plan.meta.style ?? 'unspecified',
        required: assessment.report.required,
        available: assessment.report.available,
        shortages: assessment.report.shortages,
        coverage: Math.round(assessment.report.coverage * 100),
        totalRequiredBlocks: assessment.report.requiredBlocks,
        options: assessment.options,
        substitutionCandidates: assessment.substitutions,
        sourcingLines: assessment.sourcing.lines,
        unknownItems: assessment.sourcing.unknownItems,
        verifiedVersion: assessment.sourcing.verifiedVersion,
      };
      const result = await generateStructured({
        chain: this.options.chain,
        schema: QuartermasterAdviceSchema,
        schemaName: 'quartermaster_advice',
        system: quartermasterSystemPrompt(),
        user: `<facts>\n${JSON.stringify(facts, null, 2)}\n</facts>\n\n${
          options.request ? `The player asked: ${options.request}\n\n` : ''
        }Write a concise message explaining the situation and the options. Choose substitutions only from substitutionCandidates (from/to must match a candidate). Choose at most one option id.`,
        maxRetries: 1,
        maxTokens: 1200,
        signal: options.signal,
      });
      const validPairs = new Set<string>();
      for (const entry of assessment.substitutions) {
        for (const candidate of entry.candidates) {
          validPairs.add(`${candidate.from}->${candidate.to}`);
        }
      }
      const filtered = result.data.chosenSubstitutions.filter((pair) =>
        validPairs.has(`${pair.from}->${pair.to}`),
      );
      if (filtered.length !== result.data.chosenSubstitutions.length) {
        warnings.push('Dropped substitution picks that were not in the candidate list.');
      }
      const selectedOption =
        result.data.selectedOption &&
        assessment.options.some((option) => option.id === result.data.selectedOption)
          ? result.data.selectedOption
          : null;
      return {
        advice: { ...result.data, chosenSubstitutions: filtered, selectedOption },
        llmUsed: true,
        warnings,
      };
    } catch (error) {
      warnings.push(`Quartermaster LLM failed: ${errorMessage(error)}`);
      return { advice: this.deterministicAdvice(assessment), llmUsed: false, warnings };
    }
  }

  deterministicAdvice(assessment: QuartermasterAssessment): QuartermasterAdvice {
    const report = assessment.report;
    const shortage = shortageList(report.shortages, 6).join(', ');
    const advice = deterministicShoppingAdvice(assessment.sourcing, { maxItems: 5 });
    const message =
      report.coverage >= 0.9999
        ? 'You have all the materials for this build. Say !confirm to start.'
        : `You have about ${Math.round(report.coverage * 100)}% of the ${report.requiredBlocks} blocks needed (${report.coveredBlocks} covered). Missing: ${shortage}. ` +
          `Options: ${assessment.options
            .map((option) => `!${option.id} ${option.title}`)
            .join('; ')}.\n${advice}`;
    const topPicks = assessment.substitutions
      .map((entry) => entry.candidates[0])
      .filter((candidate): candidate is SubstitutionCandidate => Boolean(candidate))
      .map((candidate) => ({ from: candidate.from, to: candidate.to }));
    return {
      message: message.slice(0, 2000),
      chosenSubstitutions: topPicks,
      selectedOption: assessment.options.find((option) => option.kind === 'gather')?.id ?? null,
    };
  }

  async shoppingAdvice(
    required: Record<string, number>,
    available: Record<string, number>,
    options: { signal?: AbortSignal; maxItems?: number } = {},
  ): Promise<{ message: string; context: SourcingContext; llmUsed: boolean; warnings: string[] }> {
    const context = buildSourcingContext(required, available, this.resolver);
    const warnings: string[] = [];
    const fallback = deterministicShoppingAdvice(context, { maxItems: options.maxItems ?? 8 });
    if (this.options.enableLlm === false || !this.options.chain) {
      return { message: fallback, context, llmUsed: false, warnings };
    }
    const availableProviders = await this.options.chain.available();
    if (availableProviders.length === 0) {
      return { message: fallback, context, llmUsed: false, warnings };
    }
    try {
      const result = await generateStructured({
        chain: this.options.chain,
        schema: ShoppingAdviceSchema,
        schemaName: 'shopping_advice',
        system: `You explain Minecraft material shortages using only supplied facts. Never invent recipes, locations or item properties. If an item has no verified entry, say the sourcing is unknown and suggest the Minecraft Wiki. Give exact counts and stack estimates. Return JSON {"message": string} only.`,
        user: `<facts>\n${JSON.stringify(
          {
            missing: context.entries,
            unknownItems: context.unknownItems,
            baseMaterials: context.baseMaterials,
            verifiedVersion: context.verifiedVersion,
            versionWarning: context.versionWarning,
          },
          null,
          2,
        )}\n</facts>\n\nWrite a friendly, ordered gathering plan for the player. Mention the biggest items first and note when a crafting step yields multiple items.`,
        maxRetries: 1,
        maxTokens: 1000,
        signal: options.signal,
      });
      return { message: result.data.message, context, llmUsed: true, warnings };
    } catch (error) {
      warnings.push(`Shopping advisor LLM failed: ${errorMessage(error)}`);
      return { message: fallback, context, llmUsed: false, warnings };
    }
  }

  recheck(
    assessment: QuartermasterAssessment,
    available: Record<string, number>,
  ): QuartermasterAssessment {
    void available;
    return assessment;
  }

  formatReport(report: MaterialReport): string {
    return [
      `Coverage ${Math.round(report.coverage * 100)}% (${report.coveredBlocks}/${report.requiredBlocks} blocks).`,
      `Required: ${Object.entries(report.required)
        .slice(0, 10)
        .map(([item, count]) => `${itemName(item)} x${formatStacks(count)}`)
        .join(', ')}`,
      Object.keys(report.shortages).length > 0
        ? `Shortages: ${shortageList(report.shortages, 8).join(', ')}`
        : 'No shortages.',
      `Phases: ${report.perPhase
        .map((phase) => `${phase.phase} ${Math.round(phase.coverage * 100)}%`)
        .join(', ')}`,
    ].join('\n');
  }
}

export function phaseLabel(phase: Phase): string {
  return phase;
}

export function filterOptionalComponents(
  componentIds: string[],
  labels: Map<string, string>,
): { keep: string[]; drop: string[] } {
  const keep: string[] = [];
  const drop: string[] = [];
  for (const id of componentIds) {
    if (isOptionalComponent(id, labels.get(id))) drop.push(id);
    else keep.push(id);
  }
  return { keep, drop };
}
