import type { CommandRunner } from '../executor/types.js';
import { parseDataGetResponse, parseInventory, type InventoryParseOptions } from './snbt.js';

export interface InventoryScan {
  items: Record<string, number>;
  stackCount: number;
  ok: boolean;
  error?: string;
}

/** Read a player's inventory through `/data get entity <player> Inventory`. */
export async function scanInventory(
  runner: CommandRunner,
  player: string,
  options: InventoryParseOptions = {},
): Promise<InventoryScan> {
  let result;
  try {
    result = await runner.run(`data get entity ${player} Inventory`, {
      timeoutMs: 6_000,
      silentTimeoutMs: 3_000,
    });
  } catch (error) {
    return {
      items: {},
      stackCount: 0,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (!result.ok) {
    // An empty inventory can produce a failure line on some versions.
    return {
      items: {},
      stackCount: 0,
      ok: false,
      error: result.error ?? result.raw.slice(-1).join(' '),
    };
  }
  const raw = result.raw.join('\n').trim();
  if (!raw) return { items: {}, stackCount: 0, ok: true };
  try {
    const value = parseDataGetResponse(raw).value;
    const parsed = parseInventory(value, options);
    return { items: parsed.items, stackCount: parsed.stackCount, ok: true };
  } catch (error) {
    return {
      items: {},
      stackCount: 0,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
