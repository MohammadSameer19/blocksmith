import { blockName } from '../dsl/block.js';
import type { RecipeResolver } from './recipes.js';
import {
  formatRecipeNode,
  shoppingList,
  type RecipeTreeNode,
  type SourcingFile,
  type SourcingMethod,
  loadSourcing,
} from './recipes.js';

export interface SourcingContextEntry {
  item: string;
  displayName: string;
  missing: number;
  stacks: number;
  methods: SourcingMethod[];
  tree: RecipeTreeNode;
  treeLines: string[];
}

export interface SourcingContext {
  verifiedVersion: string;
  versionWarning?: string;
  entries: SourcingContextEntry[];
  unknownItems: string[];
  baseMaterials: Record<string, number>;
  lines: string[];
}

export function sourcingVersionWarning(
  kb: SourcingFile,
  targetVersion: string,
): string | undefined {
  if (kb.verifiedVersion === targetVersion) return undefined;
  return `Sourcing knowledge base was verified for ${kb.verifiedVersion}, but the bot targets ${targetVersion}. Treat guidance as approximate.`;
}

export function lookupMethods(item: string, kb: SourcingFile = loadSourcing()): SourcingMethod[] {
  return kb.entries[item]?.methods ?? kb.entries[blockName(item)]?.methods ?? [];
}

export function buildSourcingContext(
  required: Record<string, number>,
  available: Record<string, number>,
  resolver: RecipeResolver,
  kb: SourcingFile = resolver.sourcing,
): SourcingContext {
  const lines = shoppingList(required, available, resolver);
  const entries: SourcingContextEntry[] = [];
  const unknownItems: string[] = [];
  const allTrees: RecipeTreeNode[] = [];
  const contextLines: string[] = [];

  for (const line of lines) {
    const methods = lookupMethods(line.item, kb);
    const tree = line.recipe ?? resolver.resolve(line.item, line.missing, available);
    allTrees.push(tree);
    if (methods.length === 0 && tree.kind === 'unknown') unknownItems.push(line.item);
    entries.push({
      item: line.item,
      displayName: itemName(line.item),
      missing: line.missing,
      stacks: line.stacks,
      methods,
      tree,
      treeLines: formatRecipeNode(tree),
    });
    contextLines.push(`${itemName(line.item)}: missing ${line.missing} (~${line.stacks} stacks)`);
    for (const treeLine of formatRecipeNode(tree)) contextLines.push(`  ${treeLine}`);
    for (const method of methods) {
      contextLines.push(`  obtain: ${formatMethod(method)}`);
    }
  }

  const context: SourcingContext = {
    verifiedVersion: kb.verifiedVersion,
    entries,
    unknownItems,
    baseMaterials: resolver.baseMaterials(allTrees),
    lines: contextLines,
  };
  const warning = sourcingVersionWarning(kb, resolver.data.version.minecraftVersion);
  if (warning) context.versionWarning = warning;
  return context;
}

export function formatMethod(method: SourcingMethod): string {
  const parts: string[] = [method.type];
  if (method.from) parts.push(`from ${method.from.replace(/_/g, ' ')}`);
  if (method.input) {
    const input = Object.entries(method.input)
      .map(([item, count]) => `${count} ${itemName(item)}`)
      .join(' + ');
    parts.push(`using ${input}`);
  }
  if (method.yield && method.yield !== 1) parts.push(`yields ${method.yield}`);
  if (method.tool) parts.push(`tool: ${method.tool}`);
  if (method.where) parts.push(`where: ${method.where}`);
  if (method.note) parts.push(`(${method.note})`);
  return parts.join(', ');
}

/**
 * Deterministic grounded guidance, used when the LLM is unavailable and as a
 * fallback if the model output fails validation.
 */
export function deterministicShoppingAdvice(
  context: SourcingContext,
  options: { maxItems?: number } = {},
): string {
  const maxItems = options.maxItems ?? 8;
  if (context.entries.length === 0) return 'You have everything needed for this build.';
  const lines: string[] = [];
  for (const entry of context.entries.slice(0, maxItems)) {
    const parts: string[] = [
      `${entry.displayName}: need ${entry.missing} more${entry.stacks > 1 ? ` (~${entry.stacks} stacks)` : ''}`,
    ];
    if (entry.methods.length > 0) {
      parts.push(
        entry.methods
          .slice(0, 2)
          .map((method) => formatMethod(method))
          .join(' OR '),
      );
    } else if (entry.tree.kind === 'unknown') {
      parts.push('no verified sourcing entry — check the Minecraft Wiki');
    } else {
      const leaves = entry.treeLines
        .slice(1, 4)
        .map((line) => line.trim())
        .join('; ');
      parts.push(leaves ? `craft from ${leaves}` : 'craft from basic materials');
    }
    lines.push(`- ${parts.join(' — ')}`);
  }
  if (context.entries.length > maxItems) {
    lines.push(
      `- ...and ${context.entries.length - maxItems} more items (use !shop for the full list)`,
    );
  }
  if (context.versionWarning) lines.push(`Note: ${context.versionWarning}`);
  return lines.join('\n');
}

export function itemName(item: string): string {
  return blockName(item).replace(/_/g, ' ');
}

/** Minimum stacks line for quick chat messages. */
export function stacksSummary(baseMaterials: Record<string, number>, limit = 4): string {
  const entries = Object.entries(baseMaterials).slice(0, limit);
  return entries
    .map(([item, count]) => `${itemName(item)} x${count} (${Math.ceil(count / 64)} stacks)`)
    .join(', ');
}
