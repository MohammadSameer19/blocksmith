import { blockToItem, type AliasFile } from '../voxel/bom.js';
import type { CompiledCommand } from '../executor/compiler.js';
import type { VoxelMap } from '../voxel/types.js';
import type { MaterialReport } from './report.js';

export interface ItemCount {
  item: string;
  count: number;
}

export interface ChargePlan {
  items: ItemCount[];
  totalItems: number;
}

export interface ChargeFailure {
  item: string;
  expected: number;
  removed: number;
}

export interface ChargeResult {
  ok: boolean;
  charged: Record<string, number>;
  failures: ChargeFailure[];
  raw: string[];
}

export interface ClearParse {
  removed: number;
  matched?: number;
  empty: boolean;
}

export function buildChargePlan(
  requiredOrReport: Record<string, number> | MaterialReport,
  available?: Record<string, number>,
): ChargePlan {
  const required = 'required' in requiredOrReport ? requiredOrReport.required : requiredOrReport;
  const items: ItemCount[] = [];
  let totalItems = 0;
  for (const [item, rawCount] of Object.entries(required)) {
    let count = Math.ceil(rawCount);
    if (count <= 0) continue;
    if (available) count = Math.min(count, Math.max(0, available[item] ?? 0));
    if (count <= 0) continue;
    items.push({ item, count });
    totalItems += count;
  }
  items.sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));
  return { items, totalItems };
}

/** Bill of materials for only the voxels that were successfully placed. */
export function chargesForVoxels(voxels: VoxelMap, aliases?: AliasFile): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const voxel of voxels.values()) {
    const mapping = blockToItem(voxel.state, aliases);
    if (!mapping.item) continue;
    totals[mapping.item] = (totals[mapping.item] ?? 0) + mapping.multiplier;
  }
  return Object.fromEntries(
    Object.entries(totals)
      .filter(([, count]) => count > 0)
      .map(([item, count]) => [item, Math.ceil(count)]),
  );
}

/** Item charges for compiled boxes, used to compute refunds for unplaced work. */
export function chargesForCommands(
  commands: readonly CompiledCommand[],
  aliases?: AliasFile,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const command of commands) {
    let mapping;
    try {
      mapping = blockToItem(command.state, aliases);
    } catch {
      continue;
    }
    if (!mapping.item) continue;
    totals[mapping.item] = (totals[mapping.item] ?? 0) + mapping.multiplier * command.volume;
  }
  return Object.fromEntries(
    Object.entries(totals)
      .filter(([, count]) => count > 0)
      .map(([item, count]) => [item, Math.ceil(count)]),
  );
}

export function chargeCommands(player: string, plan: ChargePlan): string[] {
  return plan.items.map(({ item, count }) => `clear ${player} ${item} ${count}`);
}

export function refundCommands(
  player: string,
  items: Record<string, number> | ItemCount[],
): string[] {
  const entries = Array.isArray(items)
    ? items
    : Object.entries(items).map(([item, count]) => ({ item, count }));
  return entries
    .filter(({ count }) => count > 0)
    .map(({ item, count }) => `give ${player} ${item} ${Math.floor(count)}`);
}

export function parseClearResponse(raw: string): ClearParse {
  const text = raw.replace(/^§./gm, '').trim();
  const removed = /Removed\s+(\d+)/i.exec(text);
  const found = /Found\s+(\d+)\s+matching/i.exec(text);
  const empty = /No items were found|No matching items|did not have/i.test(text);
  if (removed) {
    return {
      removed: Number(removed[1]),
      matched: found ? Number(found[1]) : undefined,
      empty: false,
    };
  }
  if (found) {
    return { removed: 0, matched: Number(found[1]), empty: false };
  }
  return { removed: 0, empty };
}

export interface ChargeLedgerOptions {
  player: string;
  allowPartial?: boolean;
}

/**
 * Tracks what was charged and what was successfully placed so the executor can
 * refund the unplaced fraction if a build fails midway.
 */
export class ChargeLedger {
  readonly player: string;
  private readonly charged = new Map<string, number>();
  private readonly placed = new Map<string, number>();
  private readonly allowPartial: boolean;

  constructor(options: ChargeLedgerOptions) {
    this.player = options.player;
    this.allowPartial = options.allowPartial ?? false;
  }

  recordCharge(item: string, count: number): void {
    this.charged.set(item, (this.charged.get(item) ?? 0) + Math.max(0, Math.floor(count)));
  }

  recordChargePlan(plan: ChargePlan): void {
    for (const { item, count } of plan.items) this.recordCharge(item, count);
  }

  recordPlacement(item: string, count: number): void {
    this.placed.set(item, (this.placed.get(item) ?? 0) + Math.max(0, count));
  }

  recordPlacedVoxels(voxels: VoxelMap, aliases?: AliasFile): void {
    for (const [item, count] of Object.entries(chargesForVoxels(voxels, aliases))) {
      this.recordPlacement(item, count);
    }
  }

  get chargedItems(): Record<string, number> {
    return Object.fromEntries([...this.charged.entries()].sort((a, b) => b[1] - a[1]));
  }

  get placedItems(): Record<string, number> {
    return Object.fromEntries([...this.placed.entries()].sort((a, b) => b[1] - a[1]));
  }

  refundable(): Record<string, number> {
    const refunds: Record<string, number> = {};
    for (const [item, count] of this.charged) {
      const remaining = count - (this.placed.get(item) ?? 0);
      if (remaining > 0) refunds[item] = Math.floor(remaining);
    }
    return refunds;
  }

  refundCommands(): string[] {
    return refundCommands(this.player, this.refundable());
  }

  /** Verify every charge was fully removed before starting the build. */
  verifyCharges(results: Array<{ item: string; expected: number; raw: string }>): ChargeResult {
    const charged: Record<string, number> = {};
    const failures: ChargeFailure[] = [];
    for (const result of results) {
      const parsed = parseClearResponse(result.raw);
      if (parsed.removed < result.expected && !(this.allowPartial && parsed.removed > 0)) {
        failures.push({ item: result.item, expected: result.expected, removed: parsed.removed });
      }
      if (parsed.removed > 0) {
        charged[result.item] = (charged[result.item] ?? 0) + parsed.removed;
        this.recordCharge(result.item, parsed.removed);
      }
    }
    return {
      ok: failures.length === 0,
      charged,
      failures,
      raw: results.map((result) => result.raw),
    };
  }
}

/** Split a large charge into per-command chunks (commands are not needed for clear, which caps at 64). */
export function splitChargeCount(count: number, maxPerCommand = 64): number[] {
  const chunks: number[] = [];
  let remaining = count;
  while (remaining > 0) {
    const chunk = Math.min(remaining, maxPerCommand);
    chunks.push(chunk);
    remaining -= chunk;
  }
  return chunks;
}
