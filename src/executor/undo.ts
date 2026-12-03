import { constants as fsConstants } from 'node:fs';
import { access, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Phase } from '../dsl/constants.js';
import {
  blockIdOfState,
  isAirId,
  isAttachedBlock,
  isFluidId,
  parseBlockSpec,
} from '../dsl/block.js';
import { mergeVoxels, splitBoxes } from '../voxel/merge.js';
import type { VoxelMap } from '../voxel/types.js';
import { sha256 } from '../util/hash.js';
import { vkey, type Vec3 } from '../util/vec.js';
import type { Logger } from '../util/logger.js';
import { buildFillCommand } from './compiler.js';
import { stateString } from './verify.js';
import type { WorldReader } from './types.js';

const UNLOADED = '__unloaded__';

export interface SnapshotRun {
  state: string;
  count: number;
}

export interface SnapshotRow {
  y: number;
  z: number;
  runs: SnapshotRun[];
}

export interface SnapshotRecord {
  version: 1;
  id: string;
  player: string;
  createdAt: string;
  from: Vec3;
  to: Vec3;
  rows: SnapshotRow[];
  unreadable: number;
}

export interface UndoManagerOptions {
  root: string;
  depth: number;
  logger?: Logger;
}

export interface UndoResult {
  snapshot: SnapshotRecord;
  commands: string[];
  blocks: number;
}

function safePlayer(player: string): string {
  return player.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 32) || 'player';
}

function phaseFor(state: string): Phase {
  const id = blockIdOfState(state);
  if (isAirId(id)) return 'clear';
  if (isFluidId(id)) return 'fluid';
  if (isAttachedBlock(state)) return 'attached';
  return 'solid';
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Captures the previous state of an area and restores it later. Snapshots are
 * gzip-compressed run-length rows, persisted per player. Entities and container
 * contents are not captured.
 */
export class UndoManager {
  readonly root: string;
  readonly depth: number;
  private readonly logger: Logger | undefined;
  private readonly redoStack = new Map<string, SnapshotRecord[]>();

  constructor(options: UndoManagerOptions) {
    this.root = options.root;
    this.depth = Math.max(0, options.depth);
    this.logger = options.logger;
  }

  private undoDir(player: string): string {
    return join(this.root, 'undo', safePlayer(player));
  }

  private async listSnapshots(player: string): Promise<string[]> {
    const dir = this.undoDir(player);
    if (!(await exists(dir))) return [];
    const files = await readdir(dir);
    return files
      .filter((file) => file.endsWith('.json.gz'))
      .sort()
      .reverse();
  }

  async capture(
    player: string,
    from: Vec3,
    to: Vec3,
    reader: WorldReader,
  ): Promise<SnapshotRecord> {
    const min: Vec3 = [
      Math.min(from[0], to[0]),
      Math.min(from[1], to[1]),
      Math.min(from[2], to[2]),
    ];
    const max: Vec3 = [
      Math.max(from[0], to[0]),
      Math.max(from[1], to[1]),
      Math.max(from[2], to[2]),
    ];
    const volume = (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1);
    if (volume > 1_000_000) {
      throw new Error(`Refusing to snapshot ${volume} blocks; the footprint is too large for undo`);
    }
    const rows: SnapshotRow[] = [];
    let unreadable = 0;
    for (let y = min[1]; y <= max[1]; y++) {
      for (let z = min[2]; z <= max[2]; z++) {
        const runs: SnapshotRun[] = [];
        let current: SnapshotRun | undefined;
        for (let x = min[0]; x <= max[0]; x++) {
          let observed: string | null;
          try {
            observed = await reader.blockAt([x, y, z]);
          } catch {
            observed = null;
          }
          const state = observed ?? UNLOADED;
          if (observed === null) unreadable++;
          if (current && current.state === state) {
            current.count++;
          } else {
            current = { state, count: 1 };
            runs.push(current);
          }
        }
        rows.push({ y, z, runs });
      }
    }
    const createdAt = new Date().toISOString();
    return {
      version: 1,
      id: sha256(`${player}:${createdAt}:${min.join(',')}:${max.join(',')}`).slice(0, 12),
      player,
      createdAt,
      from: min,
      to: max,
      rows,
      unreadable,
    };
  }

  async push(record: SnapshotRecord): Promise<void> {
    if (this.depth === 0) return;
    const dir = this.undoDir(record.player);
    await mkdir(dir, { recursive: true });
    const fileName = `${String(Date.parse(record.createdAt)).padStart(14, '0')}-${record.id}.json.gz`;
    await writeFile(join(dir, fileName), gzipSync(Buffer.from(JSON.stringify(record))));
    await this.prune(record.player);
  }

  private async prune(player: string): Promise<void> {
    const files = await this.listSnapshots(player);
    for (const file of files.slice(this.depth)) {
      await unlink(join(this.undoDir(player), file)).catch(() => undefined);
    }
  }

  private async loadLatest(
    player: string,
  ): Promise<{ file: string; record: SnapshotRecord } | null> {
    const files = await this.listSnapshots(player);
    const file = files[0];
    if (!file) return null;
    const fullPath = join(this.undoDir(player), file);
    try {
      const data = await readFile(fullPath);
      const record = JSON.parse(gunzipSync(data).toString('utf8')) as SnapshotRecord;
      return { file: fullPath, record };
    } catch (error) {
      this.logger?.warn({ err: String(error), file: fullPath }, 'Ignoring corrupt undo snapshot');
      await unlink(fullPath).catch(() => undefined);
      return null;
    }
  }

  async hasUndo(player: string): Promise<boolean> {
    return (await this.listSnapshots(player)).length > 0;
  }

  hasRedo(player: string): boolean {
    return (this.redoStack.get(player)?.length ?? 0) > 0;
  }

  async undo(
    player: string,
    reader: WorldReader,
    options: { fillLimit?: number } = {},
  ): Promise<UndoResult | null> {
    const latest = await this.loadLatest(player);
    if (!latest) return null;
    // Save the current world so !redo can put the build back.
    try {
      const current = await this.capture(player, latest.record.from, latest.record.to, reader);
      const stack = this.redoStack.get(player) ?? [];
      stack.push(current);
      this.redoStack.set(player, stack.slice(-this.depth));
    } catch (error) {
      this.logger?.warn({ err: String(error) }, 'Could not snapshot current state before undo');
    }
    await unlink(latest.file).catch(() => undefined);
    const commands = snapshotCommands(latest.record, options.fillLimit);
    return { snapshot: latest.record, commands, blocks: commands.length };
  }

  async redo(
    player: string,
    reader: WorldReader,
    options: { fillLimit?: number } = {},
  ): Promise<UndoResult | null> {
    const stack = this.redoStack.get(player);
    const record = stack?.pop();
    if (!record) return null;
    try {
      const previous = await this.capture(player, record.from, record.to, reader);
      await this.push(previous);
    } catch (error) {
      this.logger?.warn({ err: String(error) }, 'Could not snapshot current state before redo');
    }
    return {
      snapshot: record,
      commands: snapshotCommands(record, options.fillLimit),
      blocks: record.rows.length,
    };
  }

  static expand(record: SnapshotRecord): VoxelMap {
    const map: VoxelMap = new Map();
    for (const row of record.rows) {
      let x = record.from[0];
      for (const run of row.runs) {
        if (run.state !== UNLOADED) {
          for (let index = 0; index < run.count; index++) {
            map.set(vkey(x + index, row.y, row.z), {
              state: run.state,
              phase: phaseFor(run.state),
            });
          }
        }
        x += run.count;
      }
    }
    return map;
  }
}

/** Turn a snapshot back into fill/setblock commands, non-air and supports first. */
export function snapshotCommands(record: SnapshotRecord, fillLimit = 32_768): string[] {
  const map = UndoManager.expand(record);
  const boxes = splitBoxes(mergeVoxels(map, { includeAir: true }), fillLimit);
  return boxes.map((box) => buildFillCommand(box.state, box.min, box.max, { replace: true }));
}

/** Canonical state string for a mineflayer block-like object. */
export function worldBlockState(
  block: {
    name?: string;
    type?: number;
    getProperties?: () => Record<string, string | number | boolean>;
    properties?: Record<string, string | number | boolean>;
  } | null,
): string | null {
  if (!block?.name) return null;
  const id = block.name.includes(':') ? block.name : `minecraft:${block.name}`;
  let props: Record<string, string> = {};
  try {
    const raw = block.getProperties ? block.getProperties() : (block.properties ?? {});
    props = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, String(value)]));
  } catch {
    props = {};
  }
  return stateString(id, props);
}

/** Parse a canonical block state into its id and properties. */
export function canonicalBlockState(raw: string): { id: string; props: Record<string, string> } {
  const parsed = parseBlockSpec(raw);
  return { id: parsed.id, props: parsed.props };
}
