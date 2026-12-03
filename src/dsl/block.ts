import { readFileSync } from 'node:fs';
import minecraftData from 'minecraft-data';
import { BlockSmithError, type ValidationIssue } from '../util/errors.js';
import { resolveDataPath } from '../util/paths.js';

export interface IndexedBlockLike {
  id: number;
  name: string;
  displayName?: string;
  boundingBox?: 'block' | 'empty';
  states?: Array<{
    name: string;
    type: 'enum' | 'bool' | 'int' | 'direction';
    num_values: number;
    values?: Array<string | number>;
  }>;
}

export interface MinecraftDataLike {
  version: { minecraftVersion: string };
  blocksByName: Record<string, IndexedBlockLike>;
  blocks: Record<number, IndexedBlockLike>;
  itemsByName: Record<
    string,
    { id: number; name: string; stackSize: number; displayName?: string }
  >;
  items: Record<number, { id: number; name: string; stackSize: number; displayName?: string }>;
  recipes: Record<number, Array<RecipeLike>>;
}

export interface RecipeItemLike {
  id: number;
  count: number;
}

export interface ShapedRecipeLike {
  inShape: Array<Array<number | null>>;
  result: RecipeItemLike;
  requiresTable?: boolean;
}

export interface ShapelessRecipeLike {
  ingredients: number[];
  result: RecipeItemLike;
  requiresTable?: boolean;
}

export type RecipeLike = ShapedRecipeLike | ShapelessRecipeLike;

const dataCache = new Map<string, MinecraftDataLike>();

export function getMinecraftData(version: string): MinecraftDataLike {
  const cached = dataCache.get(version);
  if (cached) return cached;
  let data: MinecraftDataLike;
  try {
    data = minecraftData(version) as unknown as MinecraftDataLike;
  } catch (error) {
    throw new BlockSmithError(
      'UNSUPPORTED_VERSION',
      `minecraft-data does not support version "${version}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  dataCache.set(version, data);
  return data;
}

export function normalizeBlockId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  return trimmed.includes(':') ? trimmed : `minecraft:${trimmed}`;
}

export function blockName(id: string): string {
  const normalized = normalizeBlockId(id);
  return normalized.slice(normalized.indexOf(':') + 1);
}

export interface ParsedBlock {
  id: string;
  props: Record<string, string>;
}

const BLOCK_SPEC_RE = /^([a-z0-9_]+:[a-z0-9_]+|\$[a-z0-9_]+)(?:\[([^\]]*)\])?$/;

export function parseBlockSpec(raw: string): ParsedBlock {
  const spec = raw.trim().toLowerCase();
  if (spec.startsWith('$')) {
    throw new BlockSmithError('PALETTE_REF_UNRESOLVED', `Unresolved palette reference "${raw}"`);
  }
  const match = BLOCK_SPEC_RE.exec(spec);
  if (!match) {
    throw new BlockSmithError('BLOCK_SYNTAX', `Invalid block specification "${raw}"`);
  }
  const id = normalizeBlockId(match[1] as string);
  const props: Record<string, string> = {};
  const propsRaw = match[2];
  if (propsRaw) {
    for (const pair of propsRaw.split(',')) {
      const [key, value] = pair.split('=');
      if (!key || !value) {
        throw new BlockSmithError('BLOCK_SYNTAX', `Invalid block state pair "${pair}" in "${raw}"`);
      }
      if (props[key] !== undefined) {
        throw new BlockSmithError(
          'BLOCK_SYNTAX',
          `Duplicate block state property "${key}" in "${raw}"`,
        );
      }
      props[key] = value;
    }
  }
  return { id, props };
}

export function formatBlockSpec(id: string, props: Record<string, string> = {}): string {
  const keys = Object.keys(props).sort();
  if (keys.length === 0) return normalizeBlockId(id);
  return `${normalizeBlockId(id)}[${keys.map((key) => `${key}=${props[key]}`).join(',')}]`;
}

export function parseBlockState(raw: string): ParsedBlock {
  return parseBlockSpec(raw);
}

export function blockIdOfState(raw: string): string {
  return parseBlockSpec(raw).id;
}

export class BlockRegistry {
  readonly version: string;
  readonly data: MinecraftDataLike;

  constructor(version: string) {
    this.version = version;
    this.data = getMinecraftData(version);
  }

  getBlock(id: string): IndexedBlockLike | undefined {
    return this.data.blocksByName[blockName(id)];
  }

  getItem(id: string): { id: number; name: string; stackSize: number } | undefined {
    return this.data.itemsByName[blockName(id)];
  }

  hasBlock(id: string): boolean {
    return this.getBlock(id) !== undefined;
  }

  isValidState(id: string, props: Record<string, string>): string[] {
    const block = this.getBlock(id);
    if (!block) return [`Unknown block "${id}" for Minecraft ${this.version}`];
    const errors: string[] = [];
    const known = new Map((block.states ?? []).map((state) => [state.name, state]));
    for (const [key, value] of Object.entries(props)) {
      const state = known.get(key);
      if (!state) {
        errors.push(`Block ${id} has no state property "${key}"`);
        continue;
      }
      if (state.type === 'bool') {
        if (value !== 'true' && value !== 'false') {
          errors.push(`Property ${id}[${key}] must be true or false, got "${value}"`);
        }
        continue;
      }
      if (state.type === 'int') {
        const numeric = Number(value);
        if (!Number.isInteger(numeric) || numeric < 0 || numeric >= state.num_values) {
          errors.push(
            `Property ${id}[${key}] must be an integer from 0 to ${state.num_values - 1}, got "${value}"`,
          );
        }
        continue;
      }
      const allowed = (state.values ?? []).map(String);
      if (allowed.length > 0 && !allowed.includes(value)) {
        errors.push(
          `Property ${id}[${key}] has invalid value "${value}" (expected ${allowed.join('|')})`,
        );
      }
    }
    return errors;
  }

  validateBlockSpec(raw: string): ValidationIssue[] {
    let parsed: ParsedBlock;
    try {
      parsed = parseBlockSpec(raw);
    } catch (error) {
      return [
        {
          severity: 'error',
          code: 'BLOCK_SYNTAX',
          message: error instanceof Error ? error.message : String(error),
        },
      ];
    }
    const issues: ValidationIssue[] = [];
    for (const message of this.isValidState(parsed.id, parsed.props)) {
      issues.push({ severity: 'error', code: 'BLOCK_STATE', message });
    }
    return issues;
  }

  isAir(state: string): boolean {
    const id = blockIdOfState(state);
    return id === 'minecraft:air' || id === 'minecraft:cave_air' || id === 'minecraft:void_air';
  }

  isFullBlock(state: string): boolean {
    const block = this.getBlock(blockIdOfState(state));
    return block?.boundingBox === 'block';
  }

  getItemForBlock(state: string): string | undefined {
    const block = blockIdOfState(state);
    return this.getItem(block)?.name ? `minecraft:${blockName(block)}` : undefined;
  }
}

export interface BlocklistFile {
  blocks: string[];
  patterns: string[];
  attachedPhases: string[];
  lightSources: string[];
}

let cachedBlocklist: BlocklistFile | undefined;

export function loadBlocklist(): BlocklistFile {
  if (cachedBlocklist) return cachedBlocklist;
  const raw = JSON.parse(readFileSync(resolveDataPath('blocklist.json'), 'utf8')) as BlocklistFile;
  cachedBlocklist = raw;
  return raw;
}

export class Blocklist {
  private readonly exact: Set<string>;
  private readonly patterns: RegExp[];

  constructor(file: BlocklistFile = loadBlocklist()) {
    this.exact = new Set(file.blocks.map(normalizeBlockId));
    this.patterns = file.patterns.map((pattern) => new RegExp(pattern));
  }

  isBlocked(id: string, allowFluids: boolean): string | null {
    const normalized = normalizeBlockId(id);
    if (this.exact.has(normalized)) return `Block ${normalized} is blocked for safety`;
    for (const pattern of this.patterns) {
      if (pattern.test(blockName(normalized)) || pattern.test(normalized)) {
        return `Block ${normalized} matches a blocked pattern`;
      }
    }
    if (!allowFluids && (normalized === 'minecraft:water' || normalized === 'minecraft:lava')) {
      return 'Fluids are disabled (set build.allowFluids to true to allow them)';
    }
    return null;
  }
}

const AIR_IDS = new Set(['air', 'cave_air', 'void_air']);
const FLUID_IDS = new Set(['water', 'lava']);

export function isAirId(id: string): boolean {
  return AIR_IDS.has(blockName(id));
}

export function isFluidId(id: string): boolean {
  return FLUID_IDS.has(blockName(id));
}

const ATTACHED_PATTERNS = [
  /_door$/,
  /_trapdoor$/,
  /_bed$/,
  /_torch$/,
  /^torch$/,
  /_lantern$/,
  /^lantern$/,
  /_sign$/,
  /_banner$/,
  /_button$/,
  /_pressure_plate$/,
  /_carpet$/,
  /_rail$/,
  /^ladder$/,
  /^lever$/,
  /^redstone_wire$/,
  /^redstone_torch$/,
  /^redstone_wall_torch$/,
  /^tripwire_hook$/,
  /^vine$/,
  /^glow_lichen$/,
  /_sapling$/,
  /^short_grass$/,
  /^fern$/,
  /^dandelion$/,
  /^poppy$/,
  /^blue_orchid$/,
  /^allium$/,
  /^azure_bluet$/,
  /^red_tulip$/,
  /^orange_tulip$/,
  /^white_tulip$/,
  /^pink_tulip$/,
  /^oxeye_daisy$/,
  /^cornflower$/,
  /^lily_of_the_valley$/,
  /^sunflower$/,
  /^lilac$/,
  /^rose_bush$/,
  /^peony$/,
];

const LIGHT_SOURCES = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'lantern',
  'soul_lantern',
  'glowstone',
  'sea_lantern',
  'shroomlight',
  'froglight',
  'ochre_froglight',
  'verdant_froglight',
  'pearlescent_froglight',
  'jack_o_lantern',
  'campfire',
  'soul_campfire',
  'end_rod',
  'redstone_lamp',
  'fire',
  'soul_fire',
  'lava',
  'beacon',
  'conduit',
  'glow_berries',
  'candle',
  'white_candle',
  'orange_candle',
  'magenta_candle',
  'light_blue_candle',
  'yellow_candle',
  'lime_candle',
  'pink_candle',
  'gray_candle',
  'light_gray_candle',
  'cyan_candle',
  'purple_candle',
  'blue_candle',
  'brown_candle',
  'green_candle',
  'red_candle',
  'black_candle',
]);

export function isAttachedBlock(state: string): boolean {
  const name = blockName(blockIdOfState(state));
  return ATTACHED_PATTERNS.some((pattern) => pattern.test(name));
}

export function isLightSource(state: string): boolean {
  const name = blockName(blockIdOfState(state));
  return LIGHT_SOURCES.has(name);
}

export function isDoorBlock(state: string): boolean {
  return /_door$/.test(blockName(blockIdOfState(state)));
}

export function isBedBlock(state: string): boolean {
  return /_bed$/.test(blockName(blockIdOfState(state)));
}
