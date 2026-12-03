import {
  BuildPlanSchema,
  ComponentSchema,
  DesignBriefSchema,
  type BuildPlan,
  type Component,
  type DesignBrief,
} from '../dsl/schema.js';
import { PHASES } from '../dsl/constants.js';
import type { BlockRegistry } from '../dsl/block.js';
import { blockName, formatBlockSpec, parseBlockSpec, Blocklist } from '../dsl/block.js';
import { validatePlan, type PlanValidationResult } from '../dsl/validate.js';
import type { LlmChain } from '../llm/chain.js';
import { generateStructured } from '../llm/structured.js';
import { errorMessage } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import type { Vec3 } from '../util/vec.js';
import { PHASE_ORDER } from '../dsl/constants.js';
import { generateTemplatePlan, templateDescription } from './fallback.js';
import { classifyBlock, loadMaterialSets } from '../materials/substitute.js';
import {
  allowedBlockIds,
  briefSystemPrompt,
  briefUserPrompt,
  componentSystemPrompt,
  componentUserPrompt,
  examplesFor,
  repairSystemPrompt,
  type PromptContext,
} from './prompts.js';

export interface ArchitectOptions {
  chain?: LlmChain;
  registry: BlockRegistry;
  maxSize: Vec3;
  maxBlocks: number;
  allowFluids: boolean;
  repairLoops?: number;
  fallbackToTemplates?: boolean;
  logger?: Logger;
}

export interface ArchitectResult {
  plan: BuildPlan;
  brief?: DesignBrief;
  usedFallback: boolean;
  provider?: string;
  model?: string;
  warnings: string[];
  durationMs: number;
  validation?: PlanValidationResult;
  attempts: number;
}

export interface GeneratePlanOptions {
  signal?: AbortSignal;
  extraContext?: string;
}

const DEFAULT_PALETTE: Record<string, string> = {
  wall: 'minecraft:stone_bricks',
  foundation: 'minecraft:cobblestone',
  base: 'minecraft:cobblestone',
  floor: 'minecraft:oak_planks',
  floor_alt: 'minecraft:spruce_planks',
  frame: 'minecraft:oak_log',
  roof: 'minecraft:dark_oak_stairs',
  glass: 'minecraft:glass',
  door: 'minecraft:oak_door',
  accent: 'minecraft:spruce_planks',
  light: 'minecraft:lantern',
  stair: 'minecraft:oak_stairs',
  fence: 'minecraft:oak_fence',
  gate: 'minecraft:oak_fence_gate',
  bed: 'minecraft:red_bed',
  water: 'minecraft:water',
};

export class Architect {
  readonly options: ArchitectOptions;
  private readonly registry: BlockRegistry;
  private readonly ctx: PromptContext;

  constructor(options: ArchitectOptions) {
    this.options = options;
    this.registry = options.registry;
    this.ctx = {
      registry: options.registry,
      maxSize: options.maxSize,
      maxBlocks: options.maxBlocks,
      allowFluids: options.allowFluids,
    };
  }

  private logger(): Logger | undefined {
    return this.options.logger;
  }

  async generate(request: string, options: GeneratePlanOptions = {}): Promise<ArchitectResult> {
    const started = Date.now();
    const warnings: string[] = [];
    let attempts = 0;
    const chain = this.options.chain;
    let llmAvailable = false;
    if (chain) {
      try {
        llmAvailable = (await chain.available()).length > 0;
      } catch {
        llmAvailable = false;
      }
    }
    if (!llmAvailable) {
      warnings.push('No LLM provider is available; using a deterministic template.');
      return this.fallbackResult(request, warnings, started, 0);
    }

    try {
      const briefSystem = briefSystemPrompt(this.ctx);
      const brief = await generateStructured({
        chain: chain!,
        schema: DesignBriefSchema,
        schemaName: 'design_brief',
        system: briefSystem,
        user: briefUserPrompt(request, options.extraContext),
        maxRetries: 1,
        signal: options.signal,
      });
      attempts += brief.attempts;
      const sanitizedBrief = this.sanitizeBrief(brief.data, warnings);
      const components: Component[] = [];
      for (const briefComponent of sanitizedBrief.components) {
        if (options.signal?.aborted) throw new Error('Aborted');
        const component = await this.generateComponent(
          sanitizedBrief,
          briefComponent,
          components,
          options.signal,
          warnings,
        );
        attempts += component.attempts;
        components.push(component.component);
      }
      const planInput = {
        version: 1,
        meta: {
          name: sanitizedBrief.name,
          style: sanitizedBrief.style,
          notes: sanitizedBrief.notes,
          author: 'BlockSmith',
        },
        size: sanitizedBrief.size,
        terrain: { mode: 'flatten' as const, foundationDepth: 3 },
        palette: sanitizedBrief.palette,
        components,
      };
      let plan = BuildPlanSchema.parse(planInput);
      let validation = validatePlan(plan, {
        version: this.registry.version,
        maxSize: this.options.maxSize,
        maxBlocks: this.options.maxBlocks,
        allowFluids: this.options.allowFluids,
      });
      const repairLoops = this.options.repairLoops ?? 3;
      for (let loop = 0; loop < repairLoops && !validation.ok; loop++) {
        const target = this.pickRepairTarget(plan, validation);
        if (!target) break;
        const repair = await this.repairComponent(
          sanitizedBrief,
          target,
          validation.errors,
          components,
          options.signal,
        );
        attempts += repair;
        const replaced = plan.components.map((component) =>
          component.id === target.id ? target : component,
        );
        plan = BuildPlanSchema.parse({ ...plan, components: replaced });
        for (let index = 0; index < components.length; index++) {
          if (components[index]!.id === target.id) components[index] = target;
        }
        validation = validatePlan(plan, {
          version: this.registry.version,
          maxSize: this.options.maxSize,
          maxBlocks: this.options.maxBlocks,
          allowFluids: this.options.allowFluids,
        });
      }
      if (!validation.ok) {
        throw new Error(
          `Plan still invalid after repair: ${validation.errors
            .slice(0, 4)
            .map((issue) => issue.message)
            .join('; ')}`,
        );
      }
      return {
        plan,
        brief: sanitizedBrief,
        usedFallback: false,
        ...(brief.response.provider ? { provider: brief.response.provider } : {}),
        ...(brief.response.model ? { model: brief.response.model } : {}),
        warnings,
        durationMs: Date.now() - started,
        validation,
        attempts,
      };
    } catch (error) {
      const message = errorMessage(error);
      this.logger()?.warn(
        { err: message },
        'Architect LLM pipeline failed; falling back to template',
      );
      warnings.push(`LLM design failed (${message}); using a deterministic template instead.`);
      return this.fallbackResult(request, warnings, started, attempts);
    }
  }

  private fallbackResult(
    request: string,
    warnings: string[],
    started: number,
    attempts: number,
  ): ArchitectResult {
    if (this.options.fallbackToTemplates === false) {
      throw new Error(
        `No template fallback is allowed and the LLM pipeline is unavailable: ${warnings.join('; ')}`,
      );
    }
    const plan = this.buildTemplate(request);
    const validation = validatePlan(plan, {
      version: this.registry.version,
      maxSize: this.options.maxSize,
      maxBlocks: this.options.maxBlocks,
      allowFluids: this.options.allowFluids,
    });
    if (!validation.ok) {
      throw new Error(
        `Template "${templateDescription(request)}" failed validation: ${validation.errors
          .slice(0, 5)
          .map((issue) => issue.message)
          .join('; ')}`,
      );
    }
    return {
      plan,
      usedFallback: true,
      warnings: [...warnings, `Template fallback: ${templateDescription(request)}.`],
      durationMs: Date.now() - started,
      validation,
      attempts,
    };
  }

  private buildTemplate(request: string): BuildPlan {
    const sets = loadMaterialSets();
    const prompt = request.toLowerCase();
    const forced = Object.entries(sets.rolePreferences)
      .flatMap(([, names]) => names)
      .find((name) => prompt.includes(name.replace(/_/g, ' ')));
    void forced;
    return generateTemplatePlan(request, { allowFluids: this.options.allowFluids });
  }

  private sanitizeBrief(brief: DesignBrief, warnings: string[]): DesignBrief {
    const palette: Record<string, string> = {};
    const blocklist = new Blocklist();
    for (const [role, spec] of Object.entries(brief.palette)) {
      if (!/^[a-z0-9_]+$/.test(role)) {
        warnings.push(`Ignored palette role "${role}" because it is not a safe identifier.`);
        continue;
      }
      try {
        const parsed = parseBlockSpec(spec);
        if (
          !this.registry.hasBlock(parsed.id) ||
          blocklist.isBlocked(parsed.id, this.options.allowFluids)
        ) {
          const replacement = DEFAULT_PALETTE[role] ?? 'minecraft:stone_bricks';
          if (!this.registry.hasBlock(replacement)) {
            throw new Error(`No valid replacement for role ${role}`);
          }
          palette[role] = replacement;
          warnings.push(`Replaced invalid palette role "${role}" (${spec}) with ${replacement}.`);
        } else {
          palette[role] = formatBlockSpec(parsed.id, parsed.props);
        }
      } catch {
        const replacement = DEFAULT_PALETTE[role] ?? 'minecraft:stone_bricks';
        palette[role] = replacement;
        warnings.push(`Replaced malformed palette role "${role}" (${spec}) with ${replacement}.`);
      }
    }
    for (const [role, fallback] of Object.entries(DEFAULT_PALETTE)) {
      if (!palette[role] && this.registry.hasBlock(fallback)) palette[role] = fallback;
    }
    const size: Vec3 = [
      Math.max(1, Math.min(this.options.maxSize[0], brief.size[0])),
      Math.max(1, Math.min(this.options.maxSize[1], brief.size[1])),
      Math.max(1, Math.min(this.options.maxSize[2], brief.size[2])),
    ];
    if (size.some((value, index) => value !== brief.size[index])) {
      warnings.push(`Clamped brief size ${brief.size.join('x')} to ${size.join('x')}.`);
    }
    const seen = new Set<string>();
    const components = brief.components
      .filter((component) => {
        if (seen.has(component.id)) {
          warnings.push(`Dropped duplicate component id "${component.id}".`);
          return false;
        }
        seen.add(component.id);
        return PHASES.includes(component.phase);
      })
      .map((component, index) => ({
        ...component,
        id: component.id || `component_${index + 1}`,
        label: component.label || component.id,
      }));
    if (components.length === 0) {
      components.push({
        id: 'shell',
        label: 'Main structure',
        phase: 'solid',
        description: 'Build the main structure described in the brief.',
      });
    }
    return { ...brief, size, palette, components };
  }

  private async generateComponent(
    brief: DesignBrief,
    briefComponent: DesignBrief['components'][number],
    previous: Component[],
    signal: AbortSignal | undefined,
    warnings: string[],
  ): Promise<{ component: Component; attempts: number }> {
    const chain = this.options.chain!;
    const system = componentSystemPrompt(this.ctx, brief);
    const previousSummary = this.summarizeComponents(previous);
    const examples = examplesFor(briefComponent.id, brief.name, 1);
    let attempts = 0;
    let component: Component | undefined;
    let errors: string[] = [];
    for (let attempt = 0; attempt <= 1; attempt++) {
      if (attempt === 0) {
        const result = await generateStructured({
          chain,
          schema: ComponentSchema,
          schemaName: `component_${briefComponent.id}`,
          system,
          user: componentUserPrompt(briefComponent, previousSummary, examples),
          maxRetries: 1,
          signal,
        });
        attempts += result.attempts;
        component = {
          ...result.data,
          id: briefComponent.id,
          label: briefComponent.label,
          phase: briefComponent.phase,
        };
      } else {
        if (!component) break;
        const result = await generateStructured({
          chain,
          schema: ComponentSchema,
          schemaName: `repair_${briefComponent.id}`,
          system: repairSystemPrompt(this.ctx),
          user: `Component:\n${JSON.stringify(component)}\n\nValidation errors:\n${errors
            .map((line) => `- ${line}`)
            .join('\n')}\n\nFix the component and return it.`,
          maxRetries: 1,
          signal,
        });
        attempts += result.attempts;
        component = {
          ...result.data,
          id: briefComponent.id,
          label: briefComponent.label,
          phase: briefComponent.phase,
        };
      }
      const candidatePlan = BuildPlanSchema.parse({
        version: 1,
        meta: { name: brief.name, style: brief.style },
        size: brief.size,
        palette: brief.palette,
        components: [...previous, component],
      });
      const validation = validatePlan(candidatePlan, {
        version: this.registry.version,
        maxSize: this.options.maxSize,
        maxBlocks: this.options.maxBlocks,
        allowFluids: this.options.allowFluids,
      });
      const relevant = validation.errors.filter(
        (issue) =>
          issue.message.includes(`component "${briefComponent.id}"`) ||
          issue.path?.includes(`components.${previous.length}`) ||
          issue.code === 'DUPLICATE_COMPONENT' ||
          issue.code === 'UNKNOWN_STAMP',
      );
      if (relevant.length === 0 && validation.errors.length === 0) {
        if (!component) break;
        return { component, attempts };
      }
      errors = (relevant.length > 0 ? relevant : validation.errors).map((issue) => issue.message);
      warnings.push(
        `Component "${briefComponent.id}" needed repair: ${errors.slice(0, 3).join('; ')}`,
      );
    }
    throw new Error(
      `Component "${briefComponent.id}" could not be repaired: ${errors.slice(0, 5).join('; ')}`,
    );
  }

  private async repairComponent(
    brief: DesignBrief,
    component: Component,
    errors: PlanValidationResult['errors'],
    components: Component[],
    signal: AbortSignal | undefined,
  ): Promise<number> {
    const chain = this.options.chain!;
    const relevant = errors.filter(
      (issue) =>
        issue.message.includes(`component "${component.id}"`) || issue.path?.includes(component.id),
    );
    const result = await generateStructured({
      chain,
      schema: ComponentSchema,
      schemaName: `repair_${component.id}`,
      system: repairSystemPrompt(this.ctx),
      user: `Component:\n${JSON.stringify(component)}\n\nPlan size: ${brief.size.join('x')}\nPalette:\n${JSON.stringify(
        brief.palette,
      )}\n\nValidation errors:\n${(relevant.length > 0 ? relevant : errors)
        .slice(0, 20)
        .map((issue) => `- ${issue.message}`)
        .join('\n')}\n\nFix the component and return it.`,
      maxRetries: 1,
      signal,
    });
    const fixed = {
      ...result.data,
      id: component.id,
      label: component.label,
      phase: component.phase,
    };
    components[components.findIndex((entry) => entry.id === component.id)] = fixed;
    return result.attempts;
  }

  private pickRepairTarget(
    plan: BuildPlan,
    validation: PlanValidationResult,
  ): Component | undefined {
    for (const component of plan.components) {
      const relevant = validation.errors.some(
        (issue) =>
          issue.message.includes(`component "${component.id}"`) ||
          issue.path?.includes(component.id) ||
          issue.path?.includes(`components.${plan.components.indexOf(component)}`),
      );
      if (relevant) return component;
    }
    return plan.components[0];
  }

  summarizeComponents(components: Component[]): string {
    return components
      .slice()
      .sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase])
      .map(
        (component) =>
          `- ${component.id} (${component.phase}, ${component.label ?? ''}): ${component.ops.length} ops`,
      )
      .join('\n');
  }

  summarizePlan(plan: BuildPlan): string {
    const palette = Object.entries(plan.palette)
      .map(([role, block]) => `${role}=${block.replace('minecraft:', '')}`)
      .join(', ');
    const components = plan.components
      .map(
        (component) =>
          `- ${component.id} [${component.phase}] ${component.label ?? ''} (${component.ops.length} ops)`,
      )
      .join('\n');
    return `Plan "${plan.meta.name}" size ${plan.size.join('x')}\nPalette: ${palette}\nComponents:\n${components}`;
  }

  /**
   * Palette-only edits are deterministic: no LLM call. Detect a requested wood
   * or stone family and remap the affected palette entries.
   */
  applyPaletteEdit(
    plan: BuildPlan,
    request: string,
  ): { plan: BuildPlan; changedRoles: string[]; summary: string } {
    const text = request.toLowerCase().replace(/_/g, ' ');
    const sets = loadMaterialSets();
    const wood = Object.keys(sets.woodFamilies).find((family) => {
      const label = family.replace(/_/g, ' ');
      return new RegExp(`\\b${label}\\b`).test(text);
    });
    const stone = Object.entries(sets.stoneGroups)
      .flatMap(([group, members]) => [group, ...members])
      .find((name) => new RegExp(`\\b${name.replace(/_/g, ' ')}\\b`).test(text));
    const colorEntry = Object.entries(sets.colorTones)
      .map(([name]) => name)
      .find((name) => new RegExp(`\\b${name.replace(/_/g, ' ')}\\b`).test(text));

    const palette: Record<string, string> = {};
    const changedRoles: string[] = [];
    for (const [role, spec] of Object.entries(plan.palette)) {
      let next = spec;
      try {
        const parsed = parseBlockSpec(spec);
        const info = classifyBlock(parsed.id, sets);
        if (wood && info.kind === 'wood') {
          next = formatBlockSpec(`minecraft:${wood}_${info.part}`, parsed.props);
        } else if (stone && info.kind === 'stone') {
          const target = sets.stoneGroups[stone]?.includes(stone)
            ? stone
            : (sets.stoneGroups[stone]?.[0] ?? stone);
          next = formatBlockSpec(`minecraft:${target}`, parsed.props);
        } else if (colorEntry && info.kind === 'color') {
          const [, family] = info.family.split(':');
          const familyInfo = sets.colorFamilies[family!];
          if (familyInfo) {
            next = formatBlockSpec(`minecraft:${colorEntry}_${familyInfo.base}`, parsed.props);
          }
        }
      } catch {
        continue;
      }
      palette[role] = next;
      if (next !== spec) changedRoles.push(role);
    }
    if (changedRoles.length === 0) {
      return {
        plan,
        changedRoles,
        summary: 'Palette edit was not recognized; the plan is unchanged.',
      };
    }
    return {
      plan: { ...plan, palette },
      changedRoles,
      summary: `Updated palette roles: ${changedRoles.join(', ')}.`,
    };
  }

  paletteOnly(request: string): boolean {
    const text = request.toLowerCase();
    return (
      /\b(make|change|switch|use|replace)\b/.test(text) &&
      /\b(wood|planks?|log|spruce|oak|birch|jungle|acacia|dark oak|mangrove|cherry|stone|deepslate|blackstone|brick|sandstone|quartz|color|colour|white|black|grey|gray|red|blue|green)\b/.test(
        text,
      ) &&
      !/\b(add|remove|delete|door|window|roof|floor|wall|room|tower|extension|wing)\b/.test(text)
    );
  }

  allowedPalette(): string[] {
    return allowedBlockIds(this.registry, { allowFluids: this.options.allowFluids }).map((id) =>
      blockName(id),
    );
  }
}
