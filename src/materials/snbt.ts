/**
 * A small, tolerant SNBT parser. Only the subset used by `/data get` is
 * required, but compounds/lists/number suffixes/escaped strings are supported.
 */
export type SnbtValue =
  string | number | boolean | null | SnbtValue[] | { [key: string]: SnbtValue };

export class SnbtParseError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(`${message} (at offset ${offset})`);
    this.name = 'SnbtParseError';
    this.offset = offset;
  }
}

class Parser {
  private index = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  parse(): SnbtValue {
    this.skipWhitespace();
    const value = this.parseValue();
    this.skipWhitespace();
    if (this.index < this.text.length) {
      throw new SnbtParseError(
        `Unexpected trailing input "${this.text.slice(this.index, this.index + 20)}"`,
        this.index,
      );
    }
    return value;
  }

  private skipWhitespace(): void {
    while (this.index < this.text.length && /\s/.test(this.text[this.index] as string)) {
      this.index++;
    }
  }

  private peek(): string | undefined {
    return this.text[this.index];
  }

  private expect(char: string): void {
    if (this.text[this.index] !== char) {
      throw new SnbtParseError(
        `Expected "${char}" but found "${this.text[this.index] ?? 'end of input'}"`,
        this.index,
      );
    }
    this.index++;
  }

  private parseValue(): SnbtValue {
    this.skipWhitespace();
    const char = this.peek();
    if (char === undefined) throw new SnbtParseError('Unexpected end of input', this.index);
    if (char === '{') return this.parseCompound();
    if (char === '[') return this.parseListOrArray();
    if (char === '"' || char === "'") return this.parseQuotedString(char);
    return this.parseBareToken();
  }

  private parseCompound(): { [key: string]: SnbtValue } {
    this.expect('{');
    const result: { [key: string]: SnbtValue } = {};
    this.skipWhitespace();
    if (this.peek() === '}') {
      this.index++;
      return result;
    }
    while (true) {
      this.skipWhitespace();
      const key = this.parseKey();
      this.skipWhitespace();
      this.expect(':');
      const value = this.parseValue();
      result[key] = value;
      this.skipWhitespace();
      if (this.peek() === ',') {
        this.index++;
        continue;
      }
      this.expect('}');
      break;
    }
    return result;
  }

  private parseKey(): string {
    this.skipWhitespace();
    const char = this.peek();
    if (char === '"' || char === "'") return this.parseQuotedString(char);
    const start = this.index;
    while (
      this.index < this.text.length &&
      /[A-Za-z0-9_.+-]/.test(this.text[this.index] as string)
    ) {
      this.index++;
    }
    if (start === this.index) throw new SnbtParseError('Expected compound key', this.index);
    return this.text.slice(start, this.index);
  }

  private parseListOrArray(): SnbtValue[] {
    this.expect('[');
    this.skipWhitespace();
    // Typed arrays: [B; 1b, 2b] or [I; 1, 2] or [L; 1L, 2L]
    if (/^[BIL];/.test(this.text.slice(this.index))) {
      this.index += 2;
    }
    const result: SnbtValue[] = [];
    this.skipWhitespace();
    if (this.peek() === ']') {
      this.index++;
      return result;
    }
    while (true) {
      result.push(this.parseValue());
      this.skipWhitespace();
      if (this.peek() === ',') {
        this.index++;
        continue;
      }
      this.expect(']');
      break;
    }
    return result;
  }

  private parseQuotedString(quote: string): string {
    this.expect(quote);
    let result = '';
    while (this.index < this.text.length) {
      const char = this.text[this.index] as string;
      this.index++;
      if (char === quote) return result;
      if (char === '\\') {
        const next = this.text[this.index];
        if (next === undefined) throw new SnbtParseError('Unterminated escape', this.index);
        this.index++;
        if (next === 'n') result += '\n';
        else if (next === 't') result += '\t';
        else if (next === 'r') result += '\r';
        else if (next === 'u') {
          const hex = this.text.slice(this.index, this.index + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex))
            throw new SnbtParseError('Invalid unicode escape', this.index);
          result += String.fromCharCode(Number.parseInt(hex, 16));
          this.index += 4;
        } else result += next;
        continue;
      }
      result += char;
    }
    throw new SnbtParseError('Unterminated string', this.index);
  }

  private parseBareToken(): SnbtValue {
    const start = this.index;
    while (this.index < this.text.length && !/[\s,}\]:]/.test(this.text[this.index] as string)) {
      this.index++;
    }
    const token = this.text.slice(start, this.index);
    if (token === '') throw new SnbtParseError('Expected a value', start);
    if (token === 'true') return true;
    if (token === 'false') return false;
    const numeric = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)([bBsSlLfFdD])?$/.exec(token);
    if (numeric) {
      const value = Number(numeric[1]);
      if (!Number.isFinite(value)) throw new SnbtParseError(`Invalid number "${token}"`, start);
      return value;
    }
    return token;
  }
}

export function parseSnbt(text: string): SnbtValue {
  return new Parser(text.trim()).parse();
}

export interface DataGetResult {
  target: string;
  value: SnbtValue;
  raw: string;
}

const DATA_GET_PATTERNS = [
  /^(?<target>.+?) has the following entity data:\s*(?<value>[\s\S]+)$/,
  /^(?<target>.+?) has the following block data:\s*(?<value>[\s\S]+)$/,
  /^(?<target>.+?) has the following data:\s*(?<value>[\s\S]+)$/,
];

/** Extract the SNBT payload from a /data get command response. */
export function parseDataGetResponse(output: string): DataGetResult {
  const cleaned = output.replace(/^§./gm, '').trim();
  for (const pattern of DATA_GET_PATTERNS) {
    const match = pattern.exec(cleaned);
    if (match?.groups) {
      return {
        target: match.groups.target ?? '',
        value: parseSnbt(match.groups.value ?? ''),
        raw: cleaned,
      };
    }
  }
  // Some servers only return the value; accept a leading compound/list as fallback.
  if (/^[[{]/.test(cleaned)) {
    return { target: '', value: parseSnbt(cleaned), raw: cleaned };
  }
  throw new SnbtParseError(
    `Response does not look like /data get output: ${cleaned.slice(0, 80)}`,
    0,
  );
}

export interface InventoryParseOptions {
  includeArmor?: boolean;
  includeOffhand?: boolean;
  includeShulkerContents?: boolean;
}

export interface ParsedInventory {
  items: Record<string, number>;
  stackCount: number;
  skippedSlots: number;
}

const OFFHAND_SLOT = -106;

export function parseInventory(
  value: SnbtValue,
  options: InventoryParseOptions = {},
): ParsedInventory {
  const items: Record<string, number> = {};
  let stackCount = 0;
  let skippedSlots = 0;
  const entries = Array.isArray(value)
    ? value
    : isCompound(value) && Array.isArray(value.Inventory)
      ? value.Inventory
      : [];
  for (const entry of entries) {
    if (!isCompound(entry)) continue;
    const slotValue = entry.Slot ?? entry.slot;
    const slot = typeof slotValue === 'number' ? slotValue : undefined;
    if (slot !== undefined) {
      if (slot >= 100 && slot <= 103 && !options.includeArmor) {
        skippedSlots++;
        continue;
      }
      if (slot === OFFHAND_SLOT && !options.includeOffhand) {
        skippedSlots++;
        continue;
      }
    }
    const stack = stackFromCompound(entry);
    if (!stack) continue;
    stackCount++;
    items[stack.id] = (items[stack.id] ?? 0) + stack.count;
    if (options.includeShulkerContents) {
      const container = entry.components;
      if (isCompound(container)) {
        const nested = container['minecraft:container'];
        if (Array.isArray(nested)) {
          for (const nestedEntry of nested) {
            if (!isCompound(nestedEntry)) continue;
            const nestedItem = nestedEntry.item ?? nestedEntry.id;
            const nestedId = isCompound(nestedItem)
              ? typeof nestedItem.id === 'string'
                ? nestedItem.id
                : undefined
              : typeof nestedItem === 'string'
                ? nestedItem
                : undefined;
            const nestedCount =
              numberValue(
                nestedEntry.count ??
                  nestedEntry.Count ??
                  (isCompound(nestedItem) ? (nestedItem.count ?? nestedItem.Count) : undefined),
              ) ?? 1;
            if (nestedId) {
              const normalized = normalizeItemId(nestedId);
              items[normalized] = (items[normalized] ?? 0) + nestedCount;
            }
          }
        }
      }
    }
  }
  return { items: sortRecord(items), stackCount, skippedSlots };
}

function stackFromCompound(entry: {
  [key: string]: SnbtValue;
}): { id: string; count: number } | null {
  const rawId = entry.id ?? entry.Id ?? entry.item;
  let id: string | undefined;
  if (typeof rawId === 'string') id = rawId;
  else if (isCompound(rawId) && typeof rawId.id === 'string') id = rawId.id;
  if (!id) return null;
  const count = numberValue(entry.Count ?? entry.count ?? entry.amount) ?? 1;
  if (!Number.isFinite(count) || count <= 0) return null;
  return { id: normalizeItemId(id), count };
}

function isCompound(value: SnbtValue | undefined): value is { [key: string]: SnbtValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberValue(value: SnbtValue | undefined): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return undefined;
}

export function normalizeItemId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  if (trimmed === 'air' || trimmed.endsWith(':air')) return 'minecraft:air';
  return trimmed.includes(':') ? trimmed : `minecraft:${trimmed}`;
}

function sortRecord(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
}

export function aggregateItems(
  ...inventories: Array<Record<string, number>>
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const inventory of inventories) {
    for (const [item, count] of Object.entries(inventory)) {
      if (count <= 0) continue;
      totals[item] = (totals[item] ?? 0) + count;
    }
  }
  return sortRecord(totals);
}
