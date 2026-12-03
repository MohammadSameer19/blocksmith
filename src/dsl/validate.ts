import type { BuildPlan, Op } from './schema.js';
import { BuildPlanSchema } from './schema.js';
import {
  Blocklist,
  BlockRegistry,
  blockIdOfState,
  isAirId,
  parseBlockSpec,
  type BlocklistFile,
} from './block.js';
import { voxelizePlan, type ComponentVoxels, type VoxelizeResult } from './voxelize.js';
import type { VoxelMap, VoxelStats } from '../voxel/types.js';
import { PlanValidationError, type ValidationIssue } from '../util/errors.js';
import type { Vec3 } from '../util/vec.js';
import { CARDINAL_VECTORS } from '../util/vec.js';

export interface ValidatePlanOptions {
  version: string;
  maxSize?: Vec3;
  maxBlocks?: number;
  allowFluids?: boolean;
  registry?: BlockRegistry;
  blocklist?: BlocklistFile | Blocklist;
}

export interface PlanValidationResult {
  ok: boolean;
  plan?: BuildPlan;
  voxels?: VoxelMap;
  components?: Map<string, ComponentVoxels>;
  stats?: VoxelStats;
  issues: ValidationIssue[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

const BLOCK_FIELDS = ['block', 'parapet', 'pillar', 'base', 'capital', 'cap', 'rail'] as const;
const COORD_FIELDS = ['at', 'from', 'to', 'center', 'base'] as const;

function issue(
  issues: ValidationIssue[],
  code: string,
  message: string,
  path?: string,
  where?: Vec3,
): void {
  issues.push({
    severity: 'error',
    code,
    message,
    ...(path ? { path } : {}),
    ...(where ? { where } : {}),
  });
}

function pathJoin(base: string, key: string | number): string {
  return `${base}.${key}`;
}

function collectBlockSpecs(
  op: Op,
  path: string,
  into: Array<{ spec: string; path: string }>,
): void {
  for (const field of BLOCK_FIELDS) {
    const value = (op as unknown as Record<string, unknown>)[field];
    if (typeof value === 'string') into.push({ spec: value, path: pathJoin(path, field) });
  }
  if (op.op === 'floor_pattern') {
    into.push({ spec: op.blocks[0], path: pathJoin(path, 'blocks.0') });
    into.push({ spec: op.blocks[1], path: pathJoin(path, 'blocks.1') });
  }
  if (op.op === 'replace' && op.match !== '*') {
    into.push({ spec: op.match, path: pathJoin(path, 'match') });
  }
  if (op.op === 'repeat' || op.op === 'mirror') {
    op.ops.forEach((nested, index) =>
      collectBlockSpecs(nested, pathJoin(pathJoin(path, 'ops'), index), into),
    );
  }
}

function checkCoordinates(op: Op, path: string, size: Vec3, issues: ValidationIssue[]): void {
  for (const field of COORD_FIELDS) {
    const value = (op as unknown as Record<string, unknown>)[field];
    if (!Array.isArray(value) || value.length !== 3) continue;
    const point = value as Vec3;
    if (
      point.some((n) => !Number.isInteger(n)) ||
      point[0] < 0 ||
      point[1] < 0 ||
      point[2] < 0 ||
      point[0] >= size[0] ||
      point[1] >= size[1] ||
      point[2] >= size[2]
    ) {
      issue(
        issues,
        'OUT_OF_BOUNDS',
        `Coordinate ${point.join(' ')} in ${field} is outside the plan bounds (${size.join('x')})`,
        pathJoin(path, field),
        point,
      );
    }
  }
  if (op.op === 'mirror') {
    if (op.axis === 'x' && (op.around < 0 || op.around >= size[0])) {
      issue(issues, 'OUT_OF_BOUNDS', `Mirror plane x=${op.around} is outside the plan`, path);
    }
    if (op.axis === 'z' && (op.around < 0 || op.around >= size[2])) {
      issue(issues, 'OUT_OF_BOUNDS', `Mirror plane z=${op.around} is outside the plan`, path);
    }
    op.ops.forEach((nested, index) =>
      checkCoordinates(nested, pathJoin(pathJoin(path, 'ops'), index), size, issues),
    );
  }
  if (op.op === 'repeat') {
    op.ops.forEach((nested, index) =>
      checkCoordinates(nested, pathJoin(pathJoin(path, 'ops'), index), size, issues),
    );
  }
}

function checkHalves(voxels: VoxelMap, issues: ValidationIssue[]): void {
  for (const [key, voxel] of voxels) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    let parsed: ReturnType<typeof parseBlockSpec>;
    try {
      parsed = parseBlockSpec(voxel.state);
    } catch {
      continue;
    }
    const [x, y, z] = key.split(',').map(Number) as Vec3;
    if (/_door$/.test(parsed.id.replace('minecraft:', ''))) {
      const half = parsed.props.half;
      if (half !== 'lower' && half !== 'upper') {
        issue(issues, 'DOOR_INCOMPLETE', `Door at ${key} is missing its half property`, undefined, [
          x,
          y,
          z,
        ]);
        continue;
      }
      const expectedY = half === 'lower' ? y + 1 : y - 1;
      const counterpart = voxels.get(`${x},${expectedY},${z}`);
      if (!counterpart) {
        issue(
          issues,
          'DOOR_INCOMPLETE',
          `Door at ${key} is missing its ${half === 'lower' ? 'upper' : 'lower'} half`,
          undefined,
          [x, y, z],
        );
        continue;
      }
      try {
        const other = parseBlockSpec(counterpart.state);
        if (other.id !== parsed.id || other.props.half === half) {
          issue(
            issues,
            'DOOR_INCOMPLETE',
            `Door halves at ${key} do not pair correctly`,
            undefined,
            [x, y, z],
          );
        }
      } catch {
        /* block state issues are reported elsewhere */
      }
    }
    if (/_bed$/.test(parsed.id.replace('minecraft:', ''))) {
      const part = parsed.props.part;
      const facing = parsed.props.facing;
      if ((part !== 'foot' && part !== 'head') || !facing) {
        issue(issues, 'BED_INCOMPLETE', `Bed at ${key} is missing part/facing`, undefined, [
          x,
          y,
          z,
        ]);
        continue;
      }
      const direction = CARDINAL_VECTORS[facing as keyof typeof CARDINAL_VECTORS];
      if (!direction) continue;
      const dx = part === 'foot' ? direction[0] : -direction[0];
      const dz = part === 'foot' ? direction[2] : -direction[2];
      const counterpart = voxels.get(`${x + dx},${y},${z + dz}`);
      if (!counterpart) {
        issue(
          issues,
          'BED_INCOMPLETE',
          `Bed at ${key} is missing its ${part === 'foot' ? 'head' : 'foot'}`,
          undefined,
          [x, y, z],
        );
        continue;
      }
      try {
        const other = parseBlockSpec(counterpart.state);
        if (other.id !== parsed.id) {
          issue(issues, 'BED_INCOMPLETE', `Bed halves at ${key} are different blocks`, undefined, [
            x,
            y,
            z,
          ]);
        }
      } catch {
        /* ignore */
      }
    }
  }
}

export function validatePlan(input: unknown, options: ValidatePlanOptions): PlanValidationResult {
  const issues: ValidationIssue[] = [];
  const parsed = BuildPlanSchema.safeParse(input);
  if (!parsed.success) {
    for (const zodIssue of parsed.error.issues) {
      issue(
        issues,
        'SCHEMA',
        `${zodIssue.path.join('.') || '<root>'}: ${zodIssue.message}`,
        zodIssue.path.join('.'),
      );
    }
    return { ok: false, issues, errors: issues, warnings: [] };
  }
  const plan = parsed.data;
  const size = plan.size;
  const maxSize = options.maxSize ?? [64, 64, 64];
  const maxBlocks = options.maxBlocks ?? 50_000;
  if (size[0] > maxSize[0] || size[1] > maxSize[1] || size[2] > maxSize[2]) {
    issue(
      issues,
      'SIZE_LIMIT',
      `Plan size ${size.join('x')} exceeds the limit ${maxSize.join('x')}`,
    );
  }
  const volume = size[0] * size[1] * size[2];
  if (volume > maxBlocks * 8) {
    issue(
      issues,
      'SIZE_LIMIT',
      `Bounding box of ${volume} blocks is far larger than the block limit of ${maxBlocks}`,
    );
  }

  const registry = options.registry ?? new BlockRegistry(options.version);
  const blocklist =
    options.blocklist instanceof Blocklist ? options.blocklist : new Blocklist(options.blocklist);
  const allowFluids = options.allowFluids ?? false;

  for (const [role, spec] of Object.entries(plan.palette)) {
    if (!/^[a-z0-9_]+$/.test(role)) {
      issue(issues, 'PALETTE_KEY', `Palette role "${role}" must match [a-z0-9_]+`);
    }
    if (spec.startsWith('$')) {
      issue(issues, 'PALETTE_NESTED', `Palette role "${role}" must reference a concrete block`);
      continue;
    }
    for (const blockIssue of registry.validateBlockSpec(spec)) {
      issue(issues, blockIssue.code, blockIssue.message, `palette.${role}`);
    }
    try {
      const parsedBlock = parseBlockSpec(spec);
      const blocked = blocklist.isBlocked(parsedBlock.id, allowFluids);
      if (blocked) issue(issues, 'BLOCK_BLOCKED', blocked, `palette.${role}`);
    } catch {
      /* syntax issue reported above */
    }
  }

  const seenComponents = new Set<string>();
  plan.components.forEach((component, componentIndex) => {
    const basePath = `components.${componentIndex}`;
    if (seenComponents.has(component.id)) {
      issue(issues, 'DUPLICATE_COMPONENT', `Duplicate component id "${component.id}"`, basePath);
    }
    component.ops.forEach((op, opIndex) => {
      const opPath = pathJoin(pathJoin(basePath, 'ops'), opIndex);
      checkCoordinates(op, opPath, size, issues);
      if (op.op === 'stamp' && !seenComponents.has(op.component)) {
        issue(
          issues,
          'UNKNOWN_STAMP',
          `stamp references "${op.component}" but it must be defined earlier in the plan`,
          opPath,
        );
      }
      const specs: Array<{ spec: string; path: string }> = [];
      collectBlockSpecs(op, opPath, specs);
      for (const entry of specs) {
        if (entry.spec.startsWith('$')) {
          const role = entry.spec.slice(1);
          if (!plan.palette[role]) {
            issue(issues, 'UNKNOWN_ROLE', `Unknown palette role "$${role}"`, entry.path);
          }
          continue;
        }
        for (const blockIssue of registry.validateBlockSpec(entry.spec)) {
          issue(issues, blockIssue.code, blockIssue.message, entry.path);
        }
        try {
          const parsedBlock = parseBlockSpec(entry.spec);
          const blocked = blocklist.isBlocked(parsedBlock.id, allowFluids);
          if (blocked) issue(issues, 'BLOCK_BLOCKED', blocked, entry.path);
        } catch {
          /* reported */
        }
      }
    });
    seenComponents.add(component.id);
  });

  if (issues.some((current) => current.severity === 'error')) {
    return { ok: false, plan, issues, errors: issues, warnings: [] };
  }

  let voxelized: VoxelizeResult;
  try {
    voxelized = voxelizePlan(plan, {
      registry,
      maxBlocks,
      allowFluids,
      blocklist,
    });
  } catch (error) {
    issue(issues, 'VOXELIZE_FAILED', error instanceof Error ? error.message : String(error));
    return { ok: false, plan, issues, errors: issues, warnings: [] };
  }
  issues.push(...voxelized.issues);
  checkHalves(voxelized.voxels, issues);

  const errors = issues.filter((current) => current.severity === 'error');
  const warnings = issues.filter((current) => current.severity === 'warning');
  return {
    ok: errors.length === 0,
    plan,
    voxels: voxelized.voxels,
    components: voxelized.components,
    stats: voxelized.stats,
    issues,
    errors,
    warnings,
  };
}

export function validatePlanOrThrow(
  input: unknown,
  options: ValidatePlanOptions,
): PlanValidationResult & { plan: BuildPlan; voxels: VoxelMap; stats: VoxelStats } {
  const result = validatePlan(input, options);
  if (!result.ok || !result.plan || !result.voxels || !result.stats) {
    throw new PlanValidationError(result.errors.length > 0 ? result.errors : result.issues);
  }
  return result as PlanValidationResult & {
    plan: BuildPlan;
    voxels: VoxelMap;
    stats: VoxelStats;
  };
}
