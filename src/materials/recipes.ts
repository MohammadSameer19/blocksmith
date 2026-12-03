import { readFileSync } from 'node:fs';
import { getMinecraftData, type MinecraftDataLike, type RecipeLike } from '../dsl/block.js';
import { normalizeItemId } from './snbt.js';
import { blockName } from '../dsl/block.js';
import { resolveDataPath } from '../util/paths.js';

export interface SourcingRecipe {
  type: 'craft' | 'smelt' | 'stonecut' | 'mine' | 'dig' | 'other';
  input?: Record<string, number>;
  yield?: number;
  station?: string;
  note?: string;
}

export interface SourcingFile {
  verifiedVersion: string;
  updated: string;
  entries: Record<string, { methods: SourcingMethod[] }>;
  recipes?: Record<string, SourcingRecipe>;
}

export interface SourcingMethod {
  type: string;
  from?: string;
  input?: Record<string, number>;
  yield?: number;
  tool?: string;
  where?: string;
  note?: string;
}

let cachedSourcing: SourcingFile | undefined;

export function loadSourcing(): SourcingFile {
  if (cachedSourcing) return cachedSourcing;
  cachedSourcing = JSON.parse(
    readFileSync(resolveDataPath('sourcing.json'), 'utf8'),
  ) as SourcingFile;
  return cachedSourcing;
}

export interface RecipeIngredient {
  item: string;
  count: number;
}

export interface RecipeTreeNode {
  item: string;
  count: number;
  kind: 'item' | 'craft' | 'smelt' | 'raw' | 'unknown';
  station?: string;
  ingredients: RecipeTreeNode[];
  note?: string;
}

export interface RecipeResolveOptions {
  version: string;
  sourcing?: SourcingFile;
  maxDepth?: number;
  /** Items the player already has; used to prefer recipes using those. */
  available?: Record<string, number>;
  data?: MinecraftDataLike;
}

interface NormalizedRecipe {
  result: RecipeIngredient;
  ingredients: RecipeIngredient[];
  station: string;
  type: 'craft';
  requiresTable: boolean;
}

function ingredientsFromRecipe(
  recipe: RecipeLike,
  data: MinecraftDataLike,
): RecipeIngredient[] | null {
  const itemName = (id: number): string | undefined =>
    data.items[id]?.name ?? data.itemsByName[String(id)]?.name;
  const counts = new Map<string, number>();
  const add = (id: number | null | undefined) => {
    if (typeof id !== 'number') return;
    const name = itemName(id);
    if (!name) return;
    const item = normalizeItemId(name);
    counts.set(item, (counts.get(item) ?? 0) + 1);
  };
  if ('inShape' in recipe && Array.isArray(recipe.inShape)) {
    for (const row of recipe.inShape) for (const cell of row) add(cell);
  } else if ('ingredients' in recipe && Array.isArray(recipe.ingredients)) {
    for (const ingredient of recipe.ingredients) add(ingredient);
  } else {
    return null;
  }
  return [...counts.entries()].map(([item, count]) => ({ item, count }));
}

export function normalizeRecipes(data: MinecraftDataLike): Map<string, NormalizedRecipe[]> {
  const result = new Map<string, NormalizedRecipe[]>();
  for (const recipeList of Object.values(data.recipes)) {
    for (const recipe of recipeList) {
      if (!recipe.result) continue;
      const resultItem = data.items[recipe.result.id];
      if (!resultItem) continue;
      const ingredients = ingredientsFromRecipe(recipe, data);
      if (!ingredients || ingredients.length === 0) continue;
      const item = normalizeItemId(resultItem.name);
      const normalized: NormalizedRecipe = {
        result: { item, count: recipe.result.count },
        ingredients,
        station: recipe.requiresTable ? 'crafting_table' : 'inventory',
        type: 'craft',
        requiresTable: recipe.requiresTable ?? false,
      };
      const list = result.get(item) ?? [];
      list.push(normalized);
      result.set(item, list);
    }
  }
  return result;
}

function chooseRecipe(
  recipes: NormalizedRecipe[],
  available: Record<string, number> | undefined,
): NormalizedRecipe | undefined {
  const score = (recipe: NormalizedRecipe): number => {
    let value = recipe.requiresTable ? 0 : 5;
    for (const ingredient of recipe.ingredients) {
      if (available && (available[ingredient.item] ?? 0) >= ingredient.count) value += 10;
    }
    value -= recipe.ingredients.length * 0.1;
    return value;
  };
  return [...recipes].sort((a, b) => score(b) - score(a))[0];
}

function resolveWithRecipe(
  item: string,
  count: number,
  ctx: {
    recipes: Map<string, NormalizedRecipe[]>;
    sourcing: SourcingFile;
    options: RecipeResolveOptions;
    stack: Set<string>;
    depth: number;
  },
): RecipeTreeNode {
  const { recipes, sourcing, options, stack, depth } = ctx;
  if (depth > (options.maxDepth ?? 8) || stack.has(item)) {
    return { item, count, kind: 'raw', ingredients: [] };
  }
  const kbRecipe = sourcing.recipes?.[item] ?? sourcing.recipes?.[blockName(item)];
  if (kbRecipe?.input) {
    const outputPerCraft = kbRecipe.yield ?? 1;
    const crafts = Math.ceil(count / outputPerCraft);
    const children = Object.entries(kbRecipe.input).map(([inputItem, inputCount]) =>
      resolveItem(normalizeItemId(inputItem), inputCount * crafts, ctx),
    );
    return {
      item,
      count,
      kind: kbRecipe.type === 'smelt' ? 'smelt' : 'craft',
      station: kbRecipe.station ?? (kbRecipe.type === 'smelt' ? 'furnace' : undefined),
      ingredients: children,
      ...(kbRecipe.note ? { note: kbRecipe.note } : {}),
    };
  }
  const candidates = recipes.get(item);
  if (!candidates || candidates.length === 0) {
    const entry = sourcing.entries[item] ?? sourcing.entries[blockName(item)];
    return {
      item,
      count,
      kind: entry ? 'raw' : 'unknown',
      ingredients: [],
      ...(entry ? { note: entry.methods.map((method) => method.type).join(', ') } : {}),
    };
  }
  const chosen = chooseRecipe(candidates, options.available);
  if (!chosen) return { item, count, kind: 'unknown', ingredients: [] };
  const crafts = Math.ceil(count / chosen.result.count);
  stack.add(item);
  const children = chosen.ingredients.map((ingredient) =>
    resolveItem(ingredient.item, ingredient.count * crafts, ctx),
  );
  stack.delete(item);
  return {
    item,
    count,
    kind: 'craft',
    station: chosen.station,
    ingredients: children,
  };
}

function resolveItem(
  item: string,
  count: number,
  ctx: {
    recipes: Map<string, NormalizedRecipe[]>;
    sourcing: SourcingFile;
    options: RecipeResolveOptions;
    stack: Set<string>;
    depth: number;
  },
): RecipeTreeNode {
  return resolveWithRecipe(item, count, { ...ctx, depth: ctx.depth + 1 });
}

export class RecipeResolver {
  readonly data: MinecraftDataLike;
  readonly sourcing: SourcingFile;
  private readonly recipes: Map<string, NormalizedRecipe[]>;

  constructor(version: string, sourcing: SourcingFile = loadSourcing()) {
    this.data = getMinecraftData(version);
    this.sourcing = sourcing;
    this.recipes = normalizeRecipes(this.data);
  }

  resolve(item: string, count: number, available?: Record<string, number>): RecipeTreeNode {
    return resolveWithRecipe(normalizeItemId(item), count, {
      recipes: this.recipes,
      sourcing: this.sourcing,
      options: { version: this.data.version.minecraftVersion, available },
      stack: new Set(),
      depth: 0,
    });
  }

  resolveMany(items: Record<string, number>, available?: Record<string, number>): RecipeTreeNode[] {
    return Object.entries(items)
      .filter(([, count]) => count > 0)
      .map(([item, count]) => this.resolve(item, count, available));
  }

  baseMaterials(nodes: RecipeTreeNode[]): Record<string, number> {
    const totals: Record<string, number> = {};
    const visit = (node: RecipeTreeNode, multiplier = 1): void => {
      if (node.ingredients.length === 0) {
        if (node.kind !== 'unknown') {
          totals[node.item] = (totals[node.item] ?? 0) + node.count * multiplier;
        }
        return;
      }
      for (const child of node.ingredients) visit(child, multiplier);
    };
    for (const node of nodes) visit(node);
    return Object.fromEntries(
      Object.entries(totals)
        .filter(([, count]) => count > 0)
        .map(([item, count]): [string, number] => [item, Math.ceil(count)])
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    );
  }

  leafDepth(node: RecipeTreeNode): number {
    if (node.ingredients.length === 0) return 0;
    return 1 + Math.max(...node.ingredients.map((child) => this.leafDepth(child)));
  }
}

export interface ShoppingLine {
  item: string;
  needed: number;
  available: number;
  missing: number;
  stacks: number;
  recipe?: RecipeTreeNode;
}

export function shoppingList(
  required: Record<string, number>,
  available: Record<string, number>,
  resolver: RecipeResolver,
): ShoppingLine[] {
  const lines: ShoppingLine[] = [];
  for (const [item, needed] of Object.entries(required)) {
    const have = available[item] ?? 0;
    const missing = Math.max(0, needed - have);
    if (missing === 0) continue;
    lines.push({
      item,
      needed,
      available: have,
      missing,
      stacks: Math.ceil(missing / 64),
      recipe: resolver.resolve(item, missing, available),
    });
  }
  return lines.sort((a, b) => b.missing - a.missing || a.item.localeCompare(b.item));
}

export function formatRecipeNode(node: RecipeTreeNode, indent = 0): string[] {
  const prefix = `${'  '.repeat(indent)}`;
  const label = `${node.item.replace('minecraft:', '')} x${node.count}`;
  const station = node.station ? ` [${node.station}]` : '';
  const lines = [`${prefix}${label}${station}`];
  for (const child of node.ingredients) lines.push(...formatRecipeNode(child, indent + 1));
  return lines;
}
