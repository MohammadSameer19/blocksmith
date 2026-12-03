import { describe, expect, it } from 'vitest';
import {
  aggregateItems,
  normalizeItemId,
  parseDataGetResponse,
  parseInventory,
  parseSnbt,
  SnbtParseError,
} from '../../src/materials/snbt.js';

describe('parseSnbt', () => {
  it('parses compounds, lists, number suffixes and escaped strings', () => {
    const value = parseSnbt(
      '{name:"Chest",count:3b,big:12L,fraction:1.5f,flags:[1b,0b],nested:{ok:true},text:"a \\"quoted\\" value"}',
    );
    expect(value).toEqual({
      name: 'Chest',
      count: 3,
      big: 12,
      fraction: 1.5,
      flags: [1, 0],
      nested: { ok: true },
      text: 'a "quoted" value',
    });
  });

  it('parses unquoted keys and typed arrays', () => {
    expect(parseSnbt('[I;1,2,3]')).toEqual([1, 2, 3]);
    expect(parseSnbt('[B;1b,0b]')).toEqual([1, 0]);
  });

  it('reports syntax errors with an offset', () => {
    expect(() => parseSnbt('{a:}')).toThrow(SnbtParseError);
    try {
      parseSnbt('{a:}');
    } catch (error) {
      expect(error).toBeInstanceOf(SnbtParseError);
      expect((error as SnbtParseError).offset).toBeGreaterThan(0);
    }
  });
});

describe('parseDataGetResponse', () => {
  it('extracts the entity data payload and target', () => {
    const parsed = parseDataGetResponse(
      'Steve has the following entity data: {Inventory: [{Slot: 0b, id: "minecraft:stone", Count: 64b}]}',
    );
    expect(parsed.target).toBe('Steve');
    expect(parseInventory(parsed.value).items).toEqual({ 'minecraft:stone': 64 });
  });

  it('accepts a bare compound and strips formatting codes', () => {
    const parsed = parseDataGetResponse('§a{SelectedItem: {id: "minecraft:stick", count: 2}}');
    expect(parsed.target).toBe('');
    expect(parsed.value).toEqual({ SelectedItem: { id: 'minecraft:stick', count: 2 } });
  });

  it('rejects unrelated chat output', () => {
    expect(() => parseDataGetResponse('You do not have permission to use this command')).toThrow(
      SnbtParseError,
    );
  });
});

describe('parseInventory', () => {
  const inventory = parseSnbt(
    '{Inventory: [' +
      '{Slot: 0b, id: "minecraft:oak_planks", Count: 32b},' +
      '{Slot: 100b, id: "minecraft:diamond_helmet", Count: 1b},' +
      '{Slot: -106b, id: "minecraft:shield", Count: 1b},' +
      '{Slot: 5b, id: "minecraft:shulker_box", Count: 1b, components: {"minecraft:container": [' +
      '{slot: 0b, item: {id: "minecraft:diamond", count: 3b}},' +
      '{slot: 1b, item: {id: "minecraft:gold_ingot", count: 5b}}' +
      ']}}' +
      ']}',
  );

  it('skips armor and offhand slots by default', () => {
    const parsed = parseInventory(inventory);
    expect(parsed.items).toEqual({
      'minecraft:oak_planks': 32,
      'minecraft:shulker_box': 1,
    });
    expect(parsed.stackCount).toBe(2);
    expect(parsed.skippedSlots).toBe(2);
  });

  it('can include armor and offhand slots', () => {
    const parsed = parseInventory(inventory, { includeArmor: true, includeOffhand: true });
    expect(parsed.items).toMatchObject({
      'minecraft:oak_planks': 32,
      'minecraft:diamond_helmet': 1,
      'minecraft:shield': 1,
    });
    expect(parsed.skippedSlots).toBe(0);
  });

  it('can read nested shulker contents', () => {
    const parsed = parseInventory(inventory, { includeShulkerContents: true });
    expect(parsed.items).toMatchObject({
      'minecraft:diamond': 3,
      'minecraft:gold_ingot': 5,
    });
  });

  it('handles both Count and count spellings', () => {
    const parsed = parseInventory(
      parseSnbt('[{Slot: 0b, id: "minecraft:cobblestone", count: 12b}]'),
    );
    expect(parsed.items).toEqual({ 'minecraft:cobblestone': 12 });
  });
});

describe('item helpers', () => {
  it('normalizes namespaces and aggregates records', () => {
    expect(normalizeItemId('oak_planks')).toBe('minecraft:oak_planks');
    expect(normalizeItemId('MINECRAFT:STONE')).toBe('minecraft:stone');
    expect(normalizeItemId('air')).toBe('minecraft:air');
    expect(
      aggregateItems(
        { 'minecraft:stone': 2, 'minecraft:dirt': 1 },
        { 'minecraft:stone': 3, 'minecraft:oak_planks': 4 },
      ),
    ).toEqual({
      'minecraft:stone': 5,
      'minecraft:oak_planks': 4,
      'minecraft:dirt': 1,
    });
  });
});
