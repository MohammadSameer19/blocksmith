import type { Vec3 } from '../util/vec.js';
import type { MaterialReport } from './report.js';
import type { ComponentVoxels } from '../dsl/voxelize.js';
import type { VoxelMap } from '../voxel/types.js';

export interface ScaleSuggestion {
  factor: number;
  newSize: Vec3;
  estimatedBlocks: number;
  fitting: boolean;
}

/** Largest uniform scale (0.25–1) whose estimated BOM fits the available items. */
export function suggestScale(report: MaterialReport, size: Vec3, step = 0.05): ScaleSuggestion {
  let factor = 1;
  let best: ScaleSuggestion | null = null;
  while (factor >= 0.25 - 1e-9) {
    const estimatedBlocks = Math.floor(report.requiredBlocks * factor ** 3);
    const fits = estimatedBlocks <= report.coveredBlocks;
    const candidate: ScaleSuggestion = {
      factor: Math.round(factor * 100) / 100,
      newSize: [
        Math.max(1, Math.floor(size[0] * factor)),
        Math.max(1, Math.floor(size[1] * factor)),
        Math.max(1, Math.floor(size[2] * factor)),
      ],
      estimatedBlocks,
      fitting: fits,
    };
    if (fits) {
      best = candidate;
      break;
    }
    factor -= step;
  }
  return (
    best ?? {
      factor: 0.25,
      newSize: [
        Math.max(1, Math.floor(size[0] * 0.25)),
        Math.max(1, Math.floor(size[1] * 0.25)),
        Math.max(1, Math.floor(size[2] * 0.25)),
      ],
      estimatedBlocks: Math.floor(report.requiredBlocks * 0.25 ** 3),
      fitting: false,
    }
  );
}

const OPTIONAL_COMPONENT_PATTERNS = [
  /interior/i,
  /furniture/i,
  /furnish/i,
  /detail/i,
  /decor/i,
  /garden/i,
  /landscap/i,
  /optional/i,
  /lamp/i,
  /plant/i,
];

export function isOptionalComponent(id: string, label?: string): boolean {
  const text = `${id} ${label ?? ''}`;
  return OPTIONAL_COMPONENT_PATTERNS.some((pattern) => pattern.test(text));
}

/** Drop optional components (interior, decor) until the remaining BOM fits. */
export function choosePartialComponents(
  components: Map<string, ComponentVoxels>,
  available: Record<string, number>,
  requiredByComponent: Map<string, Record<string, number>>,
): { keep: string[]; drop: string[]; fitting: boolean } {
  const remaining: Record<string, number> = { ...available };
  const ordered = [...components.values()].sort((a, b) => {
    const aOptional = isOptionalComponent(a.id) ? 1 : 0;
    const bOptional = isOptionalComponent(b.id) ? 1 : 0;
    return aOptional - bOptional;
  });
  const keep: string[] = [];
  const drop: string[] = [];
  for (const component of ordered) {
    const requirement = requiredByComponent.get(component.id) ?? {};
    const fits = Object.entries(requirement).every(
      ([item, count]) => (remaining[item] ?? 0) >= count,
    );
    if (fits) {
      for (const [item, count] of Object.entries(requirement)) remaining[item] -= count;
      keep.push(component.id);
    } else {
      drop.push(component.id);
    }
  }
  return { keep, drop, fitting: drop.every((id) => isOptionalComponent(id)) };
}

export function subsetVoxels(
  components: Map<string, ComponentVoxels>,
  ids: Iterable<string>,
): VoxelMap {
  const result: VoxelMap = new Map();
  for (const id of ids) {
    const component = components.get(id);
    if (!component) continue;
    for (const [key, voxel] of component.voxels) result.set(key, voxel);
  }
  return result;
}

export function estimateRequirementsAtScale(
  required: Record<string, number>,
  factor: number,
): Record<string, number> {
  const scaled: Record<string, number> = {};
  for (const [item, count] of Object.entries(required)) {
    const value = Math.max(1, Math.ceil(count * factor ** 3));
    if (value > 0) scaled[item] = value;
  }
  return scaled;
}

export function formatScaleSuggestion(suggestion: ScaleSuggestion): string {
  return `scale ${Math.round(suggestion.factor * 100)}% → ${suggestion.newSize.join('x')} (~${suggestion.estimatedBlocks} blocks)${
    suggestion.fitting ? '' : ' (may still not fit)'
  }`;
}
