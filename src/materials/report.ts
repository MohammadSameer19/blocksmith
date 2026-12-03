import type { Phase } from '../dsl/constants.js';
import { PHASE_ORDER, PHASES } from '../dsl/constants.js';
import type { VoxelMap } from '../voxel/types.js';
import type { ComponentVoxels } from '../dsl/voxelize.js';
import { blockToItem, type AliasFile, loadAliases } from '../voxel/bom.js';
import { aggregateItems, normalizeItemId } from './snbt.js';

export interface PhaseMaterials {
  phase: Phase;
  items: Record<string, number>;
  blocks: number;
}

export interface PhaseCoverage {
  phase: Phase;
  required: Record<string, number>;
  requiredBlocks: number;
  coveredBlocks: number;
  coverage: number;
  shortages: Record<string, number>;
}

export interface ComponentCoverage {
  id: string;
  label?: string;
  phase: Phase;
  requiredBlocks: number;
  coveredBlocks: number;
  coverage: number;
}

export interface MaterialReport {
  required: Record<string, number>;
  available: Record<string, number>;
  shortages: Record<string, number>;
  surplus: Record<string, number>;
  /** Fraction of blocks that can be placed right now (0..1). */
  coverage: number;
  requiredBlocks: number;
  coveredBlocks: number;
  perPhase: PhaseCoverage[];
  perComponent: ComponentCoverage[];
  /** Phases that can be completed in construction order. */
  completePhases: Phase[];
  /** Deepest phase prefix that can be built without substitutions. */
  partialThrough: Phase | null;
  totalStacks: number;
}

export interface CoverageOptions {
  aliases?: AliasFile;
  phaseOfComponent?: Map<string, Phase>;
  componentLabels?: Map<string, string>;
}

function itemsForVoxels(
  voxels: VoxelMap,
  aliases: AliasFile,
): { items: Record<string, number>; blocks: number } {
  const items: Record<string, number> = {};
  let blocks = 0;
  for (const voxel of voxels.values()) {
    const mapping = blockToItem(voxel.state, aliases);
    if (!mapping.item) continue;
    blocks++;
    items[mapping.item] = (items[mapping.item] ?? 0) + mapping.multiplier;
  }
  return {
    items: Object.fromEntries(
      Object.entries(items)
        .filter(([, count]) => count > 0)
        .map(([item, count]) => [item, Math.ceil(count)]),
    ),
    blocks,
  };
}

export function phaseMaterials(
  voxels: VoxelMap,
  aliases: AliasFile = loadAliases(),
): PhaseMaterials[] {
  const byPhase = new Map<Phase, VoxelMap>();
  for (const [key, voxel] of voxels) {
    const map = byPhase.get(voxel.phase) ?? new Map();
    map.set(key, voxel);
    byPhase.set(voxel.phase, map);
  }
  return [...byPhase.entries()]
    .sort((a, b) => PHASE_ORDER[a[0]] - PHASE_ORDER[b[0]])
    .map(([phase, map]) => {
      const { items, blocks } = itemsForVoxels(map, aliases);
      return { phase, items, blocks };
    });
}

/**
 * Allocate available items to phases in construction order, bottom-up. Coverage
 * is measured in blocks, so a plan with 100 stone required and 50 available is
 * exactly 50% covered regardless of item-to-block multipliers.
 */
export function computeMaterialReport(
  voxels: VoxelMap,
  availableInput: Record<string, number>,
  options: CoverageOptions = {},
): MaterialReport {
  const aliases = options.aliases ?? loadAliases();
  const available: Record<string, number> = {};
  for (const [item, count] of Object.entries(availableInput)) {
    const normalized = normalizeItemId(item);
    available[normalized] = (available[normalized] ?? 0) + count;
  }

  const required = itemsForVoxels(voxels, aliases);
  const shortages: Record<string, number> = {};
  const surplus: Record<string, number> = {};
  for (const [item, count] of Object.entries(required.items)) {
    const diff = count - (available[item] ?? 0);
    if (diff > 0) shortages[item] = diff;
  }
  for (const [item, count] of Object.entries(available)) {
    const diff = count - (required.items[item] ?? 0);
    if (diff > 0) surplus[item] = diff;
  }

  const remaining = { ...available };
  const phaseCoverage: PhaseCoverage[] = [];
  const voxelsByPhase = new Map<Phase, Array<{ key: string; state: string; y: number }>>();
  for (const [key, voxel] of voxels) {
    if (!voxelsByPhase.has(voxel.phase)) voxelsByPhase.set(voxel.phase, []);
    const y = Number(key.split(',')[1] ?? 0);
    voxelsByPhase.get(voxel.phase)!.push({ key, state: voxel.state, y });
  }

  let coveredBlocks = 0;
  for (const phase of PHASES) {
    const entries = voxelsByPhase.get(phase);
    if (!entries || entries.length === 0) continue;
    entries.sort((a, b) => a.y - b.y);
    let phaseCovered = 0;
    let phaseBlocks = 0;
    const phaseRequired: Record<string, number> = {};
    for (const entry of entries) {
      const mapping = blockToItem(entry.state, aliases);
      if (!mapping.item) continue;
      phaseBlocks++;
      phaseRequired[mapping.item] = (phaseRequired[mapping.item] ?? 0) + mapping.multiplier;
      const have = remaining[mapping.item] ?? 0;
      if (have >= mapping.multiplier) {
        remaining[mapping.item] = have - mapping.multiplier;
        phaseCovered++;
        coveredBlocks++;
      } else if (have > 0) {
        // Fractional block coverage when only part of an item requirement exists.
        remaining[mapping.item] = 0;
        phaseCovered += have / mapping.multiplier;
        coveredBlocks += have / mapping.multiplier;
      }
    }
    const cleanRequired = Object.fromEntries(
      Object.entries(phaseRequired).map(([item, count]) => [item, Math.ceil(count)]),
    );
    const phaseShortages: Record<string, number> = {};
    for (const [item, count] of Object.entries(cleanRequired)) {
      const diff = count - (available[item] ?? 0);
      if (diff > 0) phaseShortages[item] = diff;
    }
    phaseCoverage.push({
      phase,
      required: cleanRequired,
      requiredBlocks: phaseBlocks,
      coveredBlocks: phaseCovered,
      coverage: phaseBlocks === 0 ? 1 : phaseCovered / phaseBlocks,
      shortages: phaseShortages,
    });
  }

  const totalBlocks = phaseCoverage.reduce((sum, phase) => sum + phase.requiredBlocks, 0);
  const completePhases: Phase[] = [];
  let partialThrough: Phase | null = null;
  for (const phase of phaseCoverage) {
    if (phase.coverage >= 0.9999) {
      completePhases.push(phase.phase);
      partialThrough = phase.phase;
    } else {
      break;
    }
  }

  const perComponent: ComponentCoverage[] = [];
  let componentCoveredTotal = 0;
  let componentBlocksTotal = 0;
  if (options.phaseOfComponent) {
    for (const [id, phase] of options.phaseOfComponent) {
      perComponent.push({
        id,
        label: options.componentLabels?.get(id),
        phase,
        requiredBlocks: 0,
        coveredBlocks: 0,
        coverage: 0,
      });
    }
  }

  const result = {
    required: required.items,
    available: Object.fromEntries(
      Object.entries(available)
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    shortages,
    surplus,
    coverage: totalBlocks === 0 ? 0 : coveredBlocks / totalBlocks,
    requiredBlocks: totalBlocks,
    coveredBlocks: Math.floor(coveredBlocks),
    perPhase: phaseCoverage,
    perComponent,
    completePhases,
    partialThrough,
    totalStacks: Object.values(required.items).reduce(
      (sum, count) => sum + Math.ceil(count / 64),
      0,
    ),
  };
  if (perComponent.length > 0) {
    componentCoveredTotal = perComponent.reduce((sum, entry) => sum + entry.coveredBlocks, 0);
    componentBlocksTotal = perComponent.reduce((sum, entry) => sum + entry.requiredBlocks, 0);
  }
  void componentCoveredTotal;
  void componentBlocksTotal;
  return result;
}

/** Compute material requirements and coverage for each component independently. */
export function componentCoverage(
  components: Map<string, ComponentVoxels>,
  available: Record<string, number>,
  aliases: AliasFile = loadAliases(),
): ComponentCoverage[] {
  const remaining = { ...available };
  const results: ComponentCoverage[] = [];
  for (const component of components.values()) {
    const { items } = itemsForVoxels(component.voxels, aliases);
    let requiredBlocks = 0;
    let covered = 0;
    for (const voxel of component.voxels.values()) {
      const mapping = blockToItem(voxel.state, aliases);
      if (!mapping.item) continue;
      requiredBlocks++;
      const have = remaining[mapping.item] ?? 0;
      if (have >= mapping.multiplier) {
        remaining[mapping.item] = have - mapping.multiplier;
        covered++;
      }
    }
    results.push({
      id: component.id,
      phase: component.voxels.values().next().value?.phase ?? 'solid',
      requiredBlocks,
      coveredBlocks: covered,
      coverage: requiredBlocks === 0 ? 1 : covered / requiredBlocks,
    });
    void items;
  }
  return results;
}

export function mergeRequired(...records: Array<Record<string, number>>): Record<string, number> {
  return aggregateItems(...records);
}

export function shortageList(shortages: Record<string, number>, limit = 10): string[] {
  return Object.entries(shortages)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([item, count]) => `${item.replace('minecraft:', '').replace(/_/g, ' ')} x${count}`);
}

export function formatStacks(count: number): string {
  const stacks = Math.ceil(count / 64);
  return count <= 64 ? `${count}` : `${count} (~${stacks} stacks)`;
}

export interface BuildSelection {
  phases: Phase[];
  componentIds: string[];
  blocks: number;
  items: Record<string, number>;
  remainingPhases: Phase[];
  remainingComponentIds: string[];
}

/** Pick a prefix of phases (and components) fully covered by the inventory. */
export function selectPartialBuild(
  requiredVoxels: VoxelMap,
  components: Map<string, ComponentVoxels>,
  available: Record<string, number>,
  aliases: AliasFile = loadAliases(),
): BuildSelection {
  const remaining = { ...available };
  const selectedPhases: Phase[] = [];
  const remainingPhases: Phase[] = [];
  let phaseCut = false;
  const phaseItems: Record<string, number> = {};

  for (const phase of PHASES) {
    if (phaseCut) {
      const present = [...requiredVoxels.values()].some((voxel) => voxel.phase === phase);
      if (present) remainingPhases.push(phase);
      continue;
    }
    const phaseVoxels: VoxelMap = new Map();
    for (const [key, voxel] of requiredVoxels) {
      if (voxel.phase === phase) phaseVoxels.set(key, voxel);
    }
    if (phaseVoxels.size === 0) continue;
    const { items } = itemsForVoxels(phaseVoxels, aliases);
    const missing = Object.entries(items).filter(([item, count]) => (remaining[item] ?? 0) < count);
    if (missing.length > 0) {
      phaseCut = true;
      remainingPhases.push(phase);
      continue;
    }
    for (const [item, count] of Object.entries(items)) remaining[item] -= count;
    selectedPhases.push(phase);
    for (const [item, count] of Object.entries(items))
      phaseItems[item] = (phaseItems[item] ?? 0) + count;
  }

  const selectedComponents: string[] = [];
  const remainingComponents: string[] = [];
  const componentBlocks: Record<string, number> = {};
  const componentRemaining = { ...available };
  for (const component of components.values()) {
    const { items } = itemsForVoxels(component.voxels, aliases);
    const missing = Object.entries(items).filter(
      ([item, count]) => (componentRemaining[item] ?? 0) < count,
    );
    if (missing.length === 0) {
      for (const [item, count] of Object.entries(items)) componentRemaining[item] -= count;
      selectedComponents.push(component.id);
      componentBlocks[component.id] = component.voxels.size;
    } else {
      remainingComponents.push(component.id);
    }
  }
  void componentBlocks;

  return {
    phases: selectedPhases,
    componentIds: selectedComponents,
    blocks: requiredVoxels.size,
    items: phaseItems,
    remainingPhases,
    remainingComponentIds: remainingComponents,
  };
}
