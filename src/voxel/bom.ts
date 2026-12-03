import { readFileSync } from 'node:fs';
import { blockIdOfState, isAirId, parseBlockSpec } from '../dsl/block.js';
import { resolveDataPath } from '../util/paths.js';
import type { VoxelMap } from './types.js';

export interface AliasFile {
  aliases: Record<string, string>;
  suffixAliases: Array<{ suffix: string; replace: string }>;
  prefixAliases: Array<{ prefix: string; replace: string }>;
  suffixDivisors: Array<{ suffix: string; divisor: number }>;
  explicitDivisors: Record<string, number>;
  stateMultipliers: string[];
  nonItems: string[];
}

export interface BomResult {
  items: Record<string, number>;
  totalItems: number;
  totalBlocks: number;
  stacks: Record<string, number>;
}

export interface BlockItemMapping {
  item: string | null;
  multiplier: number;
}

let cachedAliases: AliasFile | undefined;

export function loadAliases(): AliasFile {
  if (cachedAliases) return cachedAliases;
  cachedAliases = JSON.parse(
    readFileSync(resolveDataPath('block-item-aliases.json'), 'utf8'),
  ) as AliasFile;
  return cachedAliases;
}

export function blockToItem(state: string, aliases: AliasFile = loadAliases()): BlockItemMapping {
  const parsed = parseBlockSpec(state);
  const id = parsed.id;
  if (isAirId(id)) return { item: null, multiplier: 1 };
  if (aliases.nonItems.map((entry) => normalize(entry)).includes(id)) {
    return { item: null, multiplier: 1 };
  }
  let item = id;
  const direct = aliases.aliases[id] ?? aliases.aliases[stripNamespace(id)];
  if (direct) item = normalize(direct);

  for (const prefix of [...aliases.prefixAliases].sort(
    (a, b) => b.prefix.length - a.prefix.length,
  )) {
    const name = stripNamespace(item);
    if (name.startsWith(prefix.prefix)) {
      item = prefix.replace
        ? normalize(prefix.replace)
        : normalize(name.slice(prefix.prefix.length));
      break;
    }
  }
  for (const suffix of [...aliases.suffixAliases].sort(
    (a, b) => b.suffix.length - a.suffix.length,
  )) {
    const name = stripNamespace(item);
    if (name.endsWith(suffix.suffix)) {
      const replaced = `${name.slice(0, -suffix.suffix.length)}${suffix.replace}`;
      item = normalize(replaced);
      break;
    }
  }

  let multiplier = 1;
  const itemName = stripNamespace(item);
  for (const rule of aliases.suffixDivisors) {
    if (itemName.endsWith(stripNamespace(rule.suffix))) {
      multiplier *= 1 / rule.divisor;
      break;
    }
  }
  const explicit = aliases.explicitDivisors[id] ?? aliases.explicitDivisors[item];
  if (explicit) multiplier *= 1 / explicit;

  if (itemName.endsWith('_slab') && parsed.props.type === 'double') {
    multiplier *= 2;
  }
  for (const property of aliases.stateMultipliers) {
    const value = Number(parsed.props[property]);
    if (Number.isInteger(value) && value > 1) multiplier *= value;
  }
  return { item: normalize(item), multiplier };
}

export function computeBom(voxels: VoxelMap, aliases: AliasFile = loadAliases()): BomResult {
  const raw = new Map<string, number>();
  let totalBlocks = 0;
  for (const voxel of voxels.values()) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    totalBlocks++;
    const mapping = blockToItem(voxel.state, aliases);
    if (!mapping.item) continue;
    raw.set(mapping.item, (raw.get(mapping.item) ?? 0) + mapping.multiplier);
  }
  const items: Record<string, number> = {};
  for (const [item, count] of raw) {
    if (count <= 0) continue;
    items[item] = Math.ceil(count);
  }
  const sorted = Object.fromEntries(
    Object.entries(items).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
  const stacks: Record<string, number> = {};
  let totalItems = 0;
  for (const [item, count] of Object.entries(sorted)) {
    totalItems += count;
    stacks[item] = Math.ceil(count / 64);
  }
  return { items: sorted, totalItems, totalBlocks, stacks };
}

export function formatBom(bom: BomResult, limit = 12): string[] {
  const entries = Object.entries(bom.items);
  const lines = entries
    .slice(0, limit)
    .map(([item, count]) => `${displayItem(item)} x${count.toLocaleString()}`);
  if (entries.length > limit) lines.push(`...and ${entries.length - limit} more`);
  return lines;
}

export function displayItem(item: string): string {
  return stripNamespace(item).replace(/_/g, ' ');
}

function stripNamespace(item: string): string {
  return item.includes(':') ? item.slice(item.indexOf(':') + 1) : item;
}

function normalize(item: string): string {
  const trimmed = item.trim().toLowerCase();
  return trimmed.includes(':') ? trimmed : `minecraft:${trimmed}`;
}
