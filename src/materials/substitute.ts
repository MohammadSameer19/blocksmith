import { readFileSync } from 'node:fs';
import type { BuildPlan, Op } from '../dsl/schema.js';
import type { BlockRegistry } from '../dsl/block.js';
import { blockName, formatBlockSpec, parseBlockSpec } from '../dsl/block.js';
import { resolveDataPath } from '../util/paths.js';

export interface Tone {
  darkness: number;
  warmth: number;
}

export interface MaterialSets {
  woodFamilies: Record<string, Tone>;
  woodParts: string[];
  colorFamilies: Record<string, { suffix: string; base: string }>;
  colors: string[];
  colorTones: Record<string, Tone>;
  stoneGroups: Record<string, string[]>;
  stoneTones: Record<string, Tone>;
  rolePreferences: Record<string, string[]>;
}

let cachedSets: MaterialSets | undefined;

export function loadMaterialSets(): MaterialSets {
  if (cachedSets) return cachedSets;
  cachedSets = JSON.parse(
    readFileSync(resolveDataPath('material-sets.json'), 'utf8'),
  ) as MaterialSets;
  return cachedSets;
}

export interface FamilyInfo {
  kind: 'wood' | 'color' | 'stone' | 'other';
  family: string;
  part: string;
  tone?: Tone;
}

export function classifyBlock(raw: string, sets: MaterialSets = loadMaterialSets()): FamilyInfo {
  const name = blockName(raw);

  for (const part of [...sets.woodParts].sort((a, b) => b.length - a.length)) {
    if (!name.endsWith(`_${part}`)) continue;
    const family = name.slice(0, -(part.length + 1));
    if (sets.woodFamilies[family]) {
      return { kind: 'wood', family, part, tone: sets.woodFamilies[family] };
    }
  }

  for (const [family, info] of Object.entries(sets.colorFamilies)) {
    if (!name.endsWith(info.suffix)) continue;
    const color = name.slice(0, -info.suffix.length).replace(/^_/, '');
    if (sets.colorTones[color]) {
      return {
        kind: 'color',
        family: `${family}:${color}`,
        part: info.base,
        tone: sets.colorTones[color],
      };
    }
  }

  for (const [group, members] of Object.entries(sets.stoneGroups)) {
    if (members.includes(name)) {
      return { kind: 'stone', family: group, part: name, tone: sets.stoneTones[group] };
    }
  }

  return { kind: 'other', family: 'other', part: name };
}

export interface SubstitutionCandidate {
  from: string;
  to: string;
  kind: FamilyInfo['kind'];
  family: string;
  score: number;
  available: number;
  reason: string;
}

export interface SubstitutionOptions {
  sets?: MaterialSets;
  limit?: number;
  /** Restrict candidates to roles such as wall/floor/roof/accent. */
  role?: string;
  minimumAvailable?: number;
}

function toneDistance(a: Tone | undefined, b: Tone | undefined): number {
  if (!a || !b) return 0.5;
  return Math.abs(a.darkness - b.darkness) * 0.65 + Math.abs(a.warmth - b.warmth) * 0.35;
}

function roleScore(name: string, role: string | undefined, sets: MaterialSets): number {
  if (!role) return 0;
  const preferred = sets.rolePreferences[role] ?? [];
  return preferred.some((entry) => name === entry || name.endsWith(`_${entry}`)) ? 12 : 0;
}

/** Candidate replacements for one concrete block state, ranked by family/tone/availability. */
export function substitutionCandidates(
  raw: string,
  available: Record<string, number>,
  options: SubstitutionOptions = {},
): SubstitutionCandidate[] {
  const sets = options.sets ?? loadMaterialSets();
  const limit = options.limit ?? 5;
  const minimumAvailable = options.minimumAvailable ?? 1;
  const parsed = parseBlockSpec(raw);
  const sourceName = blockName(parsed.id);
  const info = classifyBlock(sourceName, sets);
  const candidates = new Map<string, SubstitutionCandidate>();

  const add = (targetName: string, reason: string, bonus = 0) => {
    if (targetName === sourceName) return;
    const targetId = targetName.includes(':') ? targetName : `minecraft:${targetName}`;
    const count = available[targetId] ?? 0;
    if (count < minimumAvailable) return;
    const targetInfo = classifyBlock(targetId, sets);
    const score =
      100 -
      toneDistance(info.tone, targetInfo.tone) * 30 +
      roleScore(targetName, options.role, sets) +
      bonus;
    const existing = candidates.get(targetId);
    if (!existing || existing.score < score) {
      candidates.set(targetId, {
        from: parsed.id,
        to: targetId,
        kind: info.kind,
        family: `${info.family}→${targetInfo.family}`,
        score: Math.round(score * 100) / 100,
        available: count,
        reason,
      });
    }
  };

  if (info.kind === 'wood') {
    for (const family of Object.keys(sets.woodFamilies)) {
      if (family === info.family) continue;
      add(`minecraft:${family}_${info.part}`, `same wood part (${info.part})`, 5);
    }
  } else if (info.kind === 'color') {
    const [family, color] = info.family.split(':');
    const infoFamily = sets.colorFamilies[family!];
    for (const candidateColor of sets.colors) {
      if (candidateColor === color) continue;
      add(
        `minecraft:${candidateColor}_${infoFamily?.base ?? info.part}`,
        `same colour family (${family})`,
        5,
      );
    }
  } else if (info.kind === 'stone') {
    for (const [group, members] of Object.entries(sets.stoneGroups)) {
      for (const member of members) {
        if (member === sourceName) continue;
        add(
          `minecraft:${member}`,
          group === info.family ? 'same stone group' : 'different stone group',
          group === info.family ? 10 : 0,
        );
      }
    }
  }

  // Shape-preserving fallback: stairs→stairs, slab→slab, fence→fence, etc.
  const shape = sourceName.split('_').slice(-1)[0] ?? '';
  if (candidates.size === 0 && shape.length > 2) {
    for (const item of Object.keys(available)) {
      const name = blockName(item);
      if (name.endsWith(`_${shape}`) && name !== sourceName) {
        add(`minecraft:${name}`, `similar shape (${shape})`);
      }
    }
  }

  return [...candidates.values()]
    .sort((a, b) => b.score - a.score || b.available - a.available)
    .slice(0, limit);
}

export interface ShortageSubstitution {
  item: string;
  shortfall: number;
  candidates: SubstitutionCandidate[];
}

/** Suggest replacements for missing items, using missing block states when known. */
export function suggestSubstitutions(
  shortages: Record<string, number>,
  available: Record<string, number>,
  missingStates: string[] = [],
  options: SubstitutionOptions = {},
): ShortageSubstitution[] {
  const results: ShortageSubstitution[] = [];
  const statesByItem = new Map<string, string[]>();
  for (const state of missingStates) {
    const item = parseBlockSpec(state).id;
    if (!statesByItem.has(item)) statesByItem.set(item, []);
    statesByItem.get(item)!.push(state);
  }
  for (const [item, shortfall] of Object.entries(shortages)) {
    if (shortfall <= 0) continue;
    const states = statesByItem.get(item) ?? [item];
    const merged = new Map<string, SubstitutionCandidate>();
    for (const state of states) {
      for (const candidate of substitutionCandidates(state, available, options)) {
        const existing = merged.get(candidate.to);
        if (!existing || existing.score < candidate.score) merged.set(candidate.to, candidate);
      }
    }
    results.push({
      item,
      shortfall,
      candidates: [...merged.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, options.limit ?? 5),
    });
  }
  return results;
}

const BLOCK_FIELDS = ['block', 'parapet', 'pillar', 'base', 'capital', 'cap', 'rail'] as const;

/** Copy only the block-state properties supported by the target block. */
export function remapBlockState(raw: string, target: string, registry: BlockRegistry): string {
  const source = parseBlockSpec(raw);
  const targetId = parseBlockSpec(target).id;
  const targetBlock = registry.getBlock(targetId);
  if (!targetBlock) return formatBlockSpec(targetId);
  const supported = new Set((targetBlock.states ?? []).map((state) => state.name));
  const props: Record<string, string> = {};
  for (const [key, value] of Object.entries(source.props)) {
    if (supported.has(key)) props[key] = value;
  }
  return formatBlockSpec(targetId, props);
}

export type SubstitutionMap = Record<string, string>;

function remapSpec(raw: string, substitutions: SubstitutionMap, registry: BlockRegistry): string {
  if (raw.startsWith('$')) return raw;
  const parsed = parseBlockSpec(raw);
  const target = substitutions[parsed.id] ?? substitutions[blockName(parsed.id)];
  if (!target) return raw;
  return remapBlockState(raw, target, registry);
}

function remapOp(op: Op, substitutions: SubstitutionMap, registry: BlockRegistry): Op {
  const next = { ...op } as Record<string, unknown>;
  for (const field of BLOCK_FIELDS) {
    const value = next[field];
    if (typeof value === 'string') next[field] = remapSpec(value, substitutions, registry);
  }
  if (next.op === 'floor_pattern' && Array.isArray(next.blocks)) {
    next.blocks = (next.blocks as string[]).map((block) =>
      remapSpec(block, substitutions, registry),
    );
  }
  if (next.op === 'replace' && typeof next.match === 'string' && next.match !== '*') {
    next.match = remapSpec(next.match, substitutions, registry);
  }
  if ((next.op === 'repeat' || next.op === 'mirror') && Array.isArray(next.ops)) {
    next.ops = (next.ops as Op[]).map((child) => remapOp(child, substitutions, registry));
  }
  return next as unknown as Op;
}

/** Remap palette and concrete block specs without touching geometry or states. */
export function remapPlan(
  plan: BuildPlan,
  substitutions: SubstitutionMap,
  registry: BlockRegistry,
): BuildPlan {
  const palette: Record<string, string> = {};
  for (const [role, spec] of Object.entries(plan.palette)) {
    palette[role] = remapSpec(spec, substitutions, registry);
  }
  return {
    ...plan,
    palette,
    components: plan.components.map((component) => ({
      ...component,
      ops: component.ops.map((op) => remapOp(op, substitutions, registry)),
    })),
  };
}

/** Build a substitution map from candidate picks, e.g. oak_planks → spruce_planks. */
export function substitutionMap(picks: Array<{ from: string; to: string }>): SubstitutionMap {
  const map: SubstitutionMap = {};
  for (const pick of picks) {
    map[parseBlockSpec(pick.from).id] = parseBlockSpec(pick.to).id;
  }
  return map;
}
