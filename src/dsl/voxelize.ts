import type { BuildPlan, Op } from './schema.js';
import type { Phase } from './constants.js';
import { PHASE_ORDER } from './constants.js';
import {
  Blocklist,
  blockIdOfState,
  formatBlockSpec,
  isAirId,
  isAttachedBlock,
  isFluidId,
  parseBlockSpec,
  type BlockRegistry,
} from './block.js';
import { mirrorBlockState, mirrorPoint, rotateBlockState, rotatePoint } from './rotate.js';
import type { BlockWriter } from './writer.js';
import { fill, line3d, planeCircle } from './writer.js';
import { applyMacro } from './macros/index.js';
import { BlockSmithError, type ValidationIssue } from '../util/errors.js';
import { parseVkey, vkey, type Vec3 } from '../util/vec.js';
import type { VoxelMap, VoxelStats } from '../voxel/types.js';

export interface VoxelizeOptions {
  registry: BlockRegistry;
  maxBlocks: number;
  allowFluids: boolean;
  blocklist?: Blocklist;
}

export interface ComponentVoxels {
  id: string;
  voxels: VoxelMap;
  min: Vec3;
  max: Vec3;
}

export interface VoxelizeResult {
  voxels: VoxelMap;
  components: Map<string, ComponentVoxels>;
  issues: ValidationIssue[];
  stats: VoxelStats;
}

type PointTransform = (x: number, y: number, z: number) => Vec3;
type StateTransform = (state: string) => string;

interface Shared {
  map: VoxelMap;
  issues: ValidationIssue[];
  issueKeys: Set<string>;
  issueCounts: Map<string, number>;
  validatedStates: Map<string, string | null>;
  writes: { value: number; stopped: boolean };
}

interface WriterConfig extends VoxelizeOptions {
  size: Vec3;
  palette: Record<string, string>;
  phase: Phase;
  componentId: string;
  shared: Shared;
  transform: PointTransform;
  stateTransform: StateTransform;
}

const IDENTITY: PointTransform = (x, y, z) => [x, y, z];
const IDENTITY_STATE: StateTransform = (state) => state;
const MAX_ISSUES_PER_CODE = 25;
const MAX_ISSUES = 400;

function effectivePhase(state: string, base: Phase): Phase {
  const id = blockIdOfState(state);
  if (isAirId(id)) return 'clear';
  if (isFluidId(id)) return 'fluid';
  if (isAttachedBlock(state)) {
    return PHASE_ORDER[base] >= PHASE_ORDER.attached ? base : 'attached';
  }
  return base;
}

class PlanWriter implements BlockWriter {
  readonly size: Vec3;
  readonly phase: Phase;
  private readonly options: VoxelizeOptions;
  private readonly blocklist: Blocklist;
  private readonly palette: Record<string, string>;
  private readonly componentId: string;
  private readonly shared: Shared;
  private readonly transform: PointTransform;
  private readonly stateTransform: StateTransform;
  private readonly paletteCache = new Map<string, string | null>();

  constructor(config: WriterConfig) {
    this.size = config.size;
    this.phase = config.phase;
    this.options = {
      registry: config.registry,
      maxBlocks: config.maxBlocks,
      allowFluids: config.allowFluids,
      blocklist: config.blocklist,
    };
    this.blocklist = config.blocklist ?? new Blocklist();
    this.palette = config.palette;
    this.componentId = config.componentId;
    this.shared = config.shared;
    this.transform = config.transform;
    this.stateTransform = config.stateTransform;
  }

  get stopped(): boolean {
    return this.shared.writes.stopped;
  }

  reportIssue(
    code: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
    where?: Vec3,
  ): void {
    const key = `${code}|${message}|${where?.join(',') ?? ''}`;
    if (this.shared.issueKeys.has(key)) return;
    this.shared.issueKeys.add(key);
    const count = this.shared.issueCounts.get(code) ?? 0;
    if (count >= MAX_ISSUES_PER_CODE || this.shared.issues.length >= MAX_ISSUES) return;
    this.shared.issueCounts.set(code, count + 1);
    this.shared.issues.push({
      severity,
      code,
      message: `${message} (component "${this.componentId}")`,
      ...(where ? { where } : {}),
    });
  }

  private resolvePalette(raw: string, depth = 0): string | null {
    if (!raw.startsWith('$')) return raw;
    if (depth > 8) {
      this.reportIssue('PALETTE_CYCLE', `Palette reference ${raw} is nested too deeply`);
      return null;
    }
    const cached = this.paletteCache.get(raw);
    if (cached !== undefined) return cached;
    const role = raw.slice(1);
    const value = this.palette[role];
    if (!value) {
      this.reportIssue('UNKNOWN_ROLE', `Unknown palette role "$${role}"`);
      this.paletteCache.set(raw, null);
      return null;
    }
    const resolved = this.resolvePalette(value, depth + 1);
    this.paletteCache.set(raw, resolved);
    return resolved;
  }

  private canonicalState(raw: string, overrides?: Record<string, string>): string | null {
    const resolved = this.resolvePalette(raw);
    if (!resolved) return null;
    let parsed: ReturnType<typeof parseBlockSpec>;
    try {
      parsed = parseBlockSpec(resolved);
    } catch (error) {
      this.reportIssue('BLOCK_SYNTAX', error instanceof Error ? error.message : String(error));
      return null;
    }
    const canonical = formatBlockSpec(parsed.id, { ...parsed.props, ...(overrides ?? {}) });
    const cached = this.shared.validatedStates.get(canonical);
    if (cached !== undefined) return cached;
    const finalParsed = parseBlockSpec(canonical);
    const errors = this.options.registry.isValidState(finalParsed.id, finalParsed.props);
    if (errors.length > 0) {
      for (const message of errors) this.reportIssue('BLOCK_STATE', message);
      this.shared.validatedStates.set(canonical, null);
      return null;
    }
    const blocked = this.blocklist.isBlocked(finalParsed.id, this.options.allowFluids);
    if (blocked) {
      this.reportIssue('BLOCK_BLOCKED', blocked);
      this.shared.validatedStates.set(canonical, null);
      return null;
    }
    this.shared.validatedStates.set(canonical, canonical);
    return canonical;
  }

  private normalizePoint(x: number, y: number, z: number): Vec3 | null {
    const point = this.transform(x, y, z);
    if (point.some((value) => !Number.isInteger(value))) {
      this.reportIssue('NON_INTEGER', 'Block coordinates must be integers');
      return null;
    }
    if (
      point[0] < 0 ||
      point[1] < 0 ||
      point[2] < 0 ||
      point[0] >= this.size[0] ||
      point[1] >= this.size[1] ||
      point[2] >= this.size[2]
    ) {
      this.reportIssue(
        'OUT_OF_BOUNDS',
        `Block at ${point.join(' ')} is outside the plan bounds (${this.size.join('x')})`,
        'error',
        point,
      );
      return null;
    }
    return point;
  }

  write(x: number, y: number, z: number, block: string): void {
    this.writeState(x, y, z, block, {});
  }

  writeState(
    x: number,
    y: number,
    z: number,
    block: string,
    overrides: Record<string, string>,
  ): void {
    if (this.stopped) return;
    const state = this.canonicalState(block, overrides);
    if (!state) return;
    this.writeCanonical(x, y, z, state, this.phase);
  }

  writeCanonical(x: number, y: number, z: number, state: string, basePhase: Phase): void {
    if (this.stopped) return;
    const point = this.normalizePoint(x, y, z);
    if (!point) return;
    const transformed = this.stateTransform(state);
    const phase = effectivePhase(transformed, basePhase);
    this.shared.map.set(vkey(point[0], point[1], point[2]), { state: transformed, phase });
    this.shared.writes.value++;
    if (this.shared.writes.value > this.options.maxBlocks * 8) {
      this.shared.writes.stopped = true;
      this.reportIssue(
        'WRITE_LIMIT',
        `Plan expanded to more than ${this.options.maxBlocks * 8} block writes; refusing to continue`,
      );
    }
  }

  fillBox(block: string, a: Vec3, b: Vec3, mode: 'solid' | 'hollow' | 'outline'): void {
    if (this.stopped) return;
    const volume =
      (Math.abs(a[0] - b[0]) + 1) * (Math.abs(a[1] - b[1]) + 1) * (Math.abs(a[2] - b[2]) + 1);
    if (volume > this.options.maxBlocks * 8) {
      this.reportIssue('FILL_TOO_LARGE', `Fill of ${volume} blocks is too large`);
      return;
    }
    fill(this, block, a, b, mode);
  }

  replaceBox(from: Vec3, to: Vec3, match: string, block: string): void {
    if (this.stopped) return;
    const corners: Vec3[] = [];
    for (const x of [from[0], to[0]]) {
      for (const y of [from[1], to[1]]) {
        for (const z of [from[2], to[2]]) {
          corners.push(this.transform(x, y, z));
        }
      }
    }
    const min: Vec3 = [
      Math.min(...corners.map((corner) => corner[0])),
      Math.min(...corners.map((corner) => corner[1])),
      Math.min(...corners.map((corner) => corner[2])),
    ];
    const max: Vec3 = [
      Math.max(...corners.map((corner) => corner[0])),
      Math.max(...corners.map((corner) => corner[1])),
      Math.max(...corners.map((corner) => corner[2])),
    ];
    let matchId: string | null = null;
    if (match !== '*') {
      const resolved = this.resolvePalette(match);
      if (!resolved) return;
      try {
        matchId = parseBlockSpec(resolved).id;
      } catch {
        this.reportIssue('BLOCK_SYNTAX', `Invalid replace match "${match}"`);
        return;
      }
    }
    const replacement = this.canonicalState(block);
    if (!replacement) return;
    for (let y = min[1]; y <= max[1]; y++) {
      for (let z = min[2]; z <= max[2]; z++) {
        for (let x = min[0]; x <= max[0]; x++) {
          const existing = this.shared.map.get(vkey(x, y, z));
          if (!existing) continue;
          if (matchId && blockIdOfState(existing.state) !== matchId) continue;
          this.writeCanonical(x, y, z, replacement, existing.phase);
        }
      }
    }
  }

  translated(offset: Vec3): PlanWriter {
    return new PlanWriter({
      ...this.options,
      size: this.size,
      palette: this.palette,
      phase: this.phase,
      componentId: this.componentId,
      shared: this.shared,
      transform: (x, y, z) => this.transform(x + offset[0], y + offset[1], z + offset[2]),
      stateTransform: this.stateTransform,
    });
  }

  mirrored(axis: 'x' | 'z', around: number): PlanWriter {
    return new PlanWriter({
      ...this.options,
      size: this.size,
      palette: this.palette,
      phase: this.phase,
      componentId: this.componentId,
      shared: this.shared,
      transform: (x, y, z) => {
        const mirrored = mirrorPoint([x, y, z], axis, around);
        return this.transform(mirrored[0], mirrored[1], mirrored[2]);
      },
      stateTransform: (state) => this.stateTransform(mirrorBlockState(state, axis)),
    });
  }
}

function makeShared(map: VoxelMap = new Map()): Shared {
  return {
    map,
    issues: [],
    issueKeys: new Set(),
    issueCounts: new Map(),
    validatedStates: new Map(),
    writes: { value: 0, stopped: false },
  };
}

function applyPrimitive(writer: PlanWriter, op: Op): boolean {
  switch (op.op) {
    case 'fill':
      writer.fillBox(op.block, op.from, op.to, op.mode);
      return true;
    case 'box':
      writer.fillBox(op.block, op.from, op.to, op.hollow ? 'hollow' : 'solid');
      return true;
    case 'set':
      writer.write(op.at[0], op.at[1], op.at[2], op.block);
      return true;
    case 'line':
      line3d(writer, op.block, op.from, op.to);
      return true;
    case 'clear':
      fill(writer, 'minecraft:air', op.from, op.to, 'solid');
      return true;
    case 'replace':
      writer.replaceBox(op.from, op.to, op.match, op.block);
      return true;
    case 'circle': {
      const [cx, cy, cz] = op.center;
      planeCircle(
        op.axis === 'x' ? cy : cx,
        op.axis === 'y' ? cz : op.axis === 'x' ? cz : cy,
        op.radius,
        op.hollow,
        (a, b) => {
          if (op.axis === 'y') writer.write(a, cy, b, op.block);
          else if (op.axis === 'x') writer.write(cx, a, b, op.block);
          else writer.write(a, b, cz, op.block);
        },
      );
      return true;
    }
    case 'cylinder': {
      const [bx, by, bz] = op.base;
      for (let level = 0; level < op.height; level++) {
        planeCircle(
          op.axis === 'x' ? by : bx,
          op.axis === 'x' ? bz : op.axis === 'z' ? by : bz,
          op.radius,
          op.hollow,
          (a, b) => {
            if (op.axis === 'y') writer.write(a, by + level, b, op.block);
            else if (op.axis === 'x') writer.write(bx + level, a, b, op.block);
            else writer.write(a, b, bz + level, op.block);
          },
        );
      }
      return true;
    }
    case 'ellipsoid': {
      const [cx, cy, cz] = op.center;
      const [rx, ry, rz] = op.radii;
      const inside = (dx: number, dy: number, dz: number) =>
        (dx / rx) ** 2 + (dy / ry) ** 2 + (dz / rz) ** 2 <= 1;
      for (let dy = -ry; dy <= ry; dy++) {
        if (op.half === 'top' && dy < 0) continue;
        if (op.half === 'bottom' && dy > 0) continue;
        for (let dz = -rz; dz <= rz; dz++) {
          for (let dx = -rx; dx <= rx; dx++) {
            if (!inside(dx, dy, dz)) continue;
            if (
              op.hollow &&
              inside(dx + 1, dy, dz) &&
              inside(dx - 1, dy, dz) &&
              inside(dx, dy + 1, dz) &&
              inside(dx, dy - 1, dz) &&
              inside(dx, dy, dz + 1) &&
              inside(dx, dy, dz - 1)
            ) {
              continue;
            }
            writer.write(cx + dx, cy + dy, cz + dz, op.block);
          }
        }
      }
      return true;
    }
    case 'dome': {
      const [cx, cy, cz] = op.center;
      const r = op.radius;
      const inside = (dx: number, dy: number, dz: number) =>
        (dx / r) ** 2 + (dy / r) ** 2 + (dz / r) ** 2 <= 1;
      for (let dy = 0; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (!inside(dx, dy, dz)) continue;
            if (
              op.hollow &&
              inside(dx + 1, dy, dz) &&
              inside(dx - 1, dy, dz) &&
              inside(dx, dy + 1, dz) &&
              inside(dx, dy, dz + 1) &&
              inside(dx, dy, dz - 1)
            ) {
              continue;
            }
            writer.write(cx + dx, cy + dy, cz + dz, op.block);
          }
        }
      }
      return true;
    }
    case 'pyramid': {
      const [bx, by, bz] = op.base;
      for (let level = 0; level < op.height; level++) {
        const layerSize = Math.max(1, Math.round(op.size * (1 - level / op.height)));
        const inset = Math.floor((op.size - layerSize) / 2);
        fill(
          writer,
          op.block,
          [bx + inset, by + level, bz + inset],
          [bx + op.size - 1 - inset, by + level, bz + op.size - 1 - inset],
          op.hollow ? 'hollow' : 'solid',
        );
      }
      return true;
    }
    default:
      return false;
  }
}

function applyStamp(
  writer: PlanWriter,
  op: Extract<Op, { op: 'stamp' }>,
  components: Map<string, ComponentVoxels>,
): void {
  const source = components.get(op.component);
  if (!source) {
    throw new BlockSmithError(
      'UNKNOWN_STAMP',
      `stamp references component "${op.component}" which must appear before the stamping component`,
    );
  }
  const size: Vec3 = [
    source.max[0] - source.min[0] + 1,
    source.max[1] - source.min[1] + 1,
    source.max[2] - source.min[2] + 1,
  ];
  for (const [key, voxel] of source.voxels) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    const point = parseVkey(key);
    let local: Vec3 = [
      point[0] - source.min[0],
      point[1] - source.min[1],
      point[2] - source.min[2],
    ];
    let state = voxel.state;
    if (op.mirror) {
      state = mirrorBlockState(state, op.mirror);
      local =
        op.mirror === 'x'
          ? [size[0] - 1 - local[0], local[1], local[2]]
          : [local[0], local[1], size[2] - 1 - local[2]];
    }
    if (op.rotate) {
      state = rotateBlockState(state, op.rotate);
      local = rotatePoint(local, size, op.rotate);
    }
    writer.writeCanonical(
      op.at[0] + local[0],
      op.at[1] + local[1],
      op.at[2] + local[2],
      state,
      voxel.phase,
    );
  }
}

function applyOps(ops: Op[], writer: PlanWriter, components: Map<string, ComponentVoxels>): void {
  for (const op of ops) {
    if (writer.stopped) return;
    try {
      if (applyPrimitive(writer, op)) continue;
      if (applyMacro(writer, op)) continue;
      switch (op.op) {
        case 'repeat': {
          for (let index = 0; index < op.count; index++) {
            const child = writer.translated([
              op.offset[0] * index,
              op.offset[1] * index,
              op.offset[2] * index,
            ]);
            applyOps(op.ops, child, components);
          }
          break;
        }
        case 'mirror': {
          const child = writer.mirrored(op.axis, op.around);
          applyOps(op.ops, child, components);
          break;
        }
        case 'stamp':
          applyStamp(writer, op, components);
          break;
        default:
          break;
      }
    } catch (error) {
      if (error instanceof BlockSmithError) {
        writer.reportIssue(error.code, error.message);
      } else {
        writer.reportIssue('OP_FAILED', error instanceof Error ? error.message : String(error));
      }
    }
  }
}

function bboxOf(map: VoxelMap): { min: Vec3; max: Vec3 } {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let found = false;
  for (const [key, voxel] of map) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    const [x, y, z] = parseVkey(key);
    found = true;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return found
    ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    : { min: [0, 0, 0], max: [0, 0, 0] };
}

export function computeStats(map: VoxelMap): VoxelStats {
  const perPhase: Record<Phase, number> = {
    clear: 0,
    foundation: 0,
    solid: 0,
    attached: 0,
    fluid: 0,
  };
  const perBlock: Record<string, number> = {};
  let airBlocks = 0;
  for (const voxel of map.values()) {
    perPhase[voxel.phase]++;
    perBlock[voxel.state] = (perBlock[voxel.state] ?? 0) + 1;
    if (isAirId(blockIdOfState(voxel.state))) airBlocks++;
  }
  return {
    uniqueBlocks: map.size,
    totalBlocks: map.size,
    solidBlocks: map.size - airBlocks,
    airBlocks,
    perPhase,
    perBlock,
  };
}

export function voxelizePlan(plan: BuildPlan, options: VoxelizeOptions): VoxelizeResult {
  const shared = makeShared();
  const components = new Map<string, ComponentVoxels>();

  for (const component of plan.components) {
    if (components.has(component.id)) {
      shared.issues.push({
        severity: 'error',
        code: 'DUPLICATE_COMPONENT',
        message: `Duplicate component id "${component.id}"`,
      });
      continue;
    }
    const localMap: VoxelMap = new Map();
    const localShared: Shared = {
      map: localMap,
      issues: shared.issues,
      issueKeys: shared.issueKeys,
      issueCounts: shared.issueCounts,
      validatedStates: shared.validatedStates,
      writes: shared.writes,
    };
    const writer = new PlanWriter({
      ...options,
      size: plan.size,
      palette: plan.palette,
      phase: component.phase,
      componentId: component.id,
      shared: localShared,
      transform: IDENTITY,
      stateTransform: IDENTITY_STATE,
    });
    applyOps(component.ops, writer, components);
    const bounds = bboxOf(localMap);
    components.set(component.id, {
      id: component.id,
      voxels: localMap,
      min: bounds.min,
      max: bounds.max,
    });
    for (const [key, voxel] of localMap) shared.map.set(key, voxel);
  }

  const stats = computeStats(shared.map);
  if (stats.solidBlocks > options.maxBlocks) {
    shared.issues.push({
      severity: 'error',
      code: 'TOO_MANY_BLOCKS',
      message: `Plan places ${stats.solidBlocks} blocks, exceeding the limit of ${options.maxBlocks}`,
    });
  }
  if (stats.solidBlocks === 0) {
    shared.issues.push({
      severity: 'error',
      code: 'EMPTY_PLAN',
      message: 'Plan does not place any blocks',
    });
  }

  return { voxels: shared.map, components, issues: shared.issues, stats };
}

export function blockCountsByPhase(voxels: VoxelMap): Record<Phase, number> {
  const result: Record<Phase, number> = {
    clear: 0,
    foundation: 0,
    solid: 0,
    attached: 0,
    fluid: 0,
  };
  for (const voxel of voxels.values()) result[voxel.phase]++;
  return result;
}

export { formatBlockSpec };
