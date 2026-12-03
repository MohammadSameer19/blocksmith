import { BuildPlanSchema, type BuildPlan } from '../dsl/schema.js';
import type { Op } from '../dsl/schema.js';

export type TemplateKind = 'house' | 'tower' | 'bridge' | 'wall' | 'bunker' | 'farm' | 'fountain';

export interface TemplateOptions {
  allowFluids?: boolean;
}

interface Style {
  wood: string;
  stone: string;
  roof: string;
  glass: string;
  light: string;
  label: string;
}

const WOODS = [
  'oak',
  'spruce',
  'birch',
  'jungle',
  'acacia',
  'dark_oak',
  'mangrove',
  'cherry',
  'bamboo',
] as const;

const STONES: Array<{ keywords: string[]; block: string; roof: string; label: string }> = [
  {
    keywords: ['deepslate', 'dark', 'gothic'],
    block: 'deepslate_bricks',
    roof: 'deepslate_tiles',
    label: 'deepslate',
  },
  {
    keywords: ['blackstone', 'nether', 'black'],
    block: 'polished_blackstone_bricks',
    roof: 'polished_blackstone',
    label: 'blackstone',
  },
  { keywords: ['brick', 'bricks'], block: 'bricks', roof: 'bricks', label: 'brick' },
  {
    keywords: ['sandstone', 'desert', 'sand'],
    block: 'sandstone',
    roof: 'smooth_sandstone',
    label: 'sandstone',
  },
  {
    keywords: ['quartz', 'white', 'marble'],
    block: 'quartz_block',
    roof: 'quartz_block',
    label: 'quartz',
  },
  {
    keywords: ['prismarine', 'ocean', 'sea'],
    block: 'prismarine_bricks',
    roof: 'dark_prismarine',
    label: 'prismarine',
  },
  {
    keywords: ['stone', 'cobble', 'medieval'],
    block: 'stone_bricks',
    roof: 'stone_bricks',
    label: 'stone',
  },
];

function detectStyle(prompt: string): Style {
  const text = prompt.toLowerCase().replace(/[^a-z0-9_ ]/g, ' ');
  const wood =
    WOODS.find((candidate) => new RegExp(`\\b${candidate.replace('_', '[ _]')}\\b`).test(text)) ??
    'oak';
  const stone =
    STONES.find((candidate) => candidate.keywords.some((keyword) => text.includes(keyword))) ??
    STONES[STONES.length - 1]!;
  return {
    wood,
    stone: stone.block,
    roof: wood === 'oak' ? stone.roof : `${wood}_stairs`,
    glass: 'glass',
    light: 'lantern',
    label: `${wood.replace('_', ' ')} and ${stone.label}`,
  };
}

export function selectTemplate(prompt: string): TemplateKind {
  const text = prompt.toLowerCase();
  if (/\b(tower|keep|castle tower|watchtower|lighthouse)\b/.test(text)) return 'tower';
  if (/\b(bridge|viaduct|walkway)\b/.test(text)) return 'bridge';
  if (/\b(wall|rampart|battlements|fortification|castle wall)\b/.test(text)) return 'wall';
  if (/\b(bunker|bomb shelter|shelter|underground base|base)\b/.test(text)) return 'bunker';
  if (/\b(farm|field|orchard|garden|crops)\b/.test(text)) return 'farm';
  if (/\b(fountain|plaza|monument|well)\b/.test(text)) return 'fountain';
  return 'house';
}

function paletteFor(style: Style, allowFluids = false): Record<string, string> {
  return {
    foundation: `minecraft:${style.stone}`,
    wall: `minecraft:${style.wood}_planks`,
    floor: `minecraft:${style.wood}_planks`,
    floor_alt: `minecraft:stripped_${style.wood}_log`,
    frame: `minecraft:${style.wood}_log`,
    roof: `minecraft:${style.roof}`,
    glass: `minecraft:${style.glass}`,
    door: `minecraft:${style.wood}_door`,
    accent: `minecraft:${style.stone}`,
    light: `minecraft:${style.light}`,
    fence: `minecraft:${style.wood}_fence`,
    gate: `minecraft:${style.wood}_fence_gate`,
    stair: `minecraft:${style.wood}_stairs`,
    bed: 'minecraft:red_bed',
    soil: 'minecraft:dirt',
    water: allowFluids ? 'minecraft:water' : 'minecraft:blue_stained_glass',
  };
}

const fill = (
  block: string,
  from: [number, number, number],
  to: [number, number, number],
  mode = 'solid',
) => ({
  op: 'fill' as const,
  block,
  from,
  to,
  mode,
});

const box = (
  block: string,
  from: [number, number, number],
  to: [number, number, number],
  hollow = false,
) => ({
  op: 'box' as const,
  block,
  from,
  to,
  hollow,
});

const set = (block: string, at: [number, number, number]) => ({ op: 'set' as const, block, at });

const column = (block: string, at: [number, number, number], height: number, base?: string) => ({
  op: 'column' as const,
  block,
  at,
  height,
  ...(base ? { base } : {}),
});

function house(style: Style, allowFluids: boolean): BuildPlan {
  const width = 11;
  const depth = 9;
  const wallTop = 4;
  const midX = Math.floor(width / 2);
  const front = depth - 1;
  const roofY = wallTop + 1;
  const size: [number, number, number] = [width, 10, depth];

  const raw = {
    version: 1,
    meta: {
      name: 'Cottage',
      style: style.label,
      notes:
        'Template fallback: timber-framed cottage with a gable roof, chimney, flower boxes and a lit interior.',
      author: 'BlockSmith',
    },
    size,
    terrain: { mode: 'flatten', foundationDepth: 3 },
    palette: paletteFor(style, allowFluids),
    components: [
      {
        id: 'foundation',
        label: 'Stone footing',
        phase: 'foundation',
        ops: [fill('$foundation', [0, 0, 0], [width - 1, 0, depth - 1])],
      },
      {
        id: 'floor',
        label: 'Interior floor',
        phase: 'solid',
        ops: [
          {
            op: 'floor_pattern',
            blocks: ['$floor', '$floor_alt'],
            from: [1, 0, 1],
            to: [width - 2, 0, depth - 2],
            pattern: 'checker',
            axis: 'x',
          },
        ],
      },
      {
        id: 'walls',
        label: 'Timber walls',
        phase: 'solid',
        ops: [
          box('$wall', [0, 1, 0], [width - 1, wallTop, depth - 1], true),
          column('$frame', [0, 1, 0], wallTop, '$foundation'),
          column('$frame', [width - 1, 1, 0], wallTop, '$foundation'),
          column('$frame', [0, 1, depth - 1], wallTop, '$foundation'),
          column('$frame', [width - 1, 1, depth - 1], wallTop, '$foundation'),
          column('$frame', [midX, 1, 0], wallTop, '$foundation'),
          column('$frame', [midX, 1, depth - 1], wallTop, '$foundation'),
        ],
      },
      {
        id: 'openings',
        label: 'Door and windows',
        phase: 'attached',
        ops: [
          {
            op: 'door',
            block: '$door',
            at: [midX, 1, front],
            facing: 'south',
            hinge: 'left',
            open: false,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 3, front],
            to: [width - 3, 3, front],
            spacing: 3,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 3, 0],
            to: [width - 3, 3, 0],
            spacing: 3,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [0, 3, 2],
            to: [0, 3, depth - 3],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [width - 1, 3, 2],
            to: [width - 1, 3, depth - 3],
            spacing: 2,
            height: 1,
          },
        ],
      },
      {
        id: 'roof',
        label: 'Gable roof and chimney',
        phase: 'solid',
        ops: [
          {
            op: 'gable_roof',
            block: '$roof',
            from: [1, roofY, 1],
            to: [width - 2, roofY, depth - 2],
            axis: 'x',
            overhang: 1,
            hollow: false,
          },
          {
            op: 'chimney',
            block: '$accent',
            at: [width - 3, roofY + 1, 2],
            height: 3,
            cap: '$accent',
          },
          set('$stair', [midX - 2, roofY, front - 1]),
          set('$stair', [midX + 2, roofY, front - 1]),
        ],
      },
      {
        id: 'interior',
        label: 'Furnishings and lights',
        phase: 'attached',
        ops: [
          { op: 'bed', block: '$bed', at: [2, 1, 2], facing: 'south' },
          set('minecraft:crafting_table', [width - 2, 1, 2]),
          set('minecraft:chest[facing=west]', [width - 2, 1, 3]),
          set('minecraft:bookshelf', [2, 1, depth - 2]),
          set('$light', [3, wallTop, 4]),
          set('$light', [width - 4, wallTop, 4]),
          set('minecraft:potted_poppy', [midX - 2, wallTop, front - 1]),
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function tower(style: Style): BuildPlan {
  const width = 9;
  const depth = 9;
  const wallTop = 13;
  const midX = Math.floor(width / 2);
  const size: [number, number, number] = [width, 17, depth];
  const raw = {
    version: 1,
    meta: {
      name: 'Watchtower',
      style: style.label,
      notes:
        'Template fallback: square watchtower with a spiral stair, slit windows and crenellated roof.',
      author: 'BlockSmith',
    },
    size,
    palette: paletteFor(style),
    components: [
      {
        id: 'foundation',
        phase: 'foundation',
        ops: [fill('$foundation', [0, 0, 0], [width - 1, 0, depth - 1])],
      },
      {
        id: 'walls',
        phase: 'solid',
        ops: [
          box('$wall', [0, 1, 0], [width - 1, wallTop, depth - 1], true),
          column('$frame', [0, 1, 0], wallTop, '$foundation'),
          column('$frame', [width - 1, 1, 0], wallTop, '$foundation'),
          column('$frame', [0, 1, depth - 1], wallTop, '$foundation'),
          column('$frame', [width - 1, 1, depth - 1], wallTop, '$foundation'),
        ],
      },
      {
        id: 'openings',
        phase: 'attached',
        ops: [
          {
            op: 'door',
            block: '$door',
            at: [midX, 1, depth - 1],
            facing: 'south',
            hinge: 'right',
            open: false,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 4, depth - 1],
            to: [width - 3, 4, depth - 1],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 8, depth - 1],
            to: [width - 3, 8, depth - 1],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 4, 0],
            to: [width - 3, 4, 0],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 8, 0],
            to: [width - 3, 8, 0],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [0, 6, 2],
            to: [0, 6, depth - 3],
            spacing: 2,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [width - 1, 6, 2],
            to: [width - 1, 6, depth - 3],
            spacing: 2,
            height: 1,
          },
        ],
      },
      {
        id: 'stairs',
        label: 'Spiral stair',
        phase: 'solid',
        ops: [
          {
            op: 'spiral_stairs',
            block: '$stair',
            center: [midX, 1, Math.floor(depth / 2)],
            radius: 2,
            height: 12,
            clockwise: true,
            pillar: '$frame',
          },
          fill('$floor', [1, wallTop, 1], [width - 2, wallTop, depth - 2]),
        ],
      },
      {
        id: 'crenellations',
        phase: 'solid',
        ops: [
          {
            op: 'battlements',
            block: '$accent',
            from: [0, wallTop, 0],
            to: [width - 1, wallTop, depth - 1],
            height: 2,
            spacing: 2,
          },
          set('$light', [midX, wallTop + 1, midX]),
          set('minecraft:chest[facing=north]', [2, 1, 2]),
          set('minecraft:crafting_table', [2, 1, 3]),
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function bridge(style: Style): BuildPlan {
  const length = 25;
  const depth = 9;
  const deckY = 4;
  const size: [number, number, number] = [length, 9, depth];
  const raw = {
    version: 1,
    meta: {
      name: 'Stone Bridge',
      style: style.label,
      notes: 'Template fallback: supported bridge with railings, lamps and stairs at both ends.',
      author: 'BlockSmith',
    },
    size,
    palette: paletteFor(style),
    components: [
      {
        id: 'piers',
        phase: 'foundation',
        ops: [
          fill('$foundation', [5, 0, 2], [7, deckY - 1, 6]),
          fill('$foundation', [11, 0, 2], [13, deckY - 1, 6]),
          fill('$foundation', [17, 0, 2], [19, deckY - 1, 6]),
        ],
      },
      {
        id: 'deck',
        phase: 'solid',
        ops: [fill('$wall', [2, deckY, 2], [length - 3, deckY, 6])],
      },
      {
        id: 'railings',
        phase: 'solid',
        ops: [
          {
            op: 'fence_line',
            block: '$fence',
            from: [2, deckY + 1, 2],
            to: [length - 3, deckY + 1, 2],
          },
          {
            op: 'fence_line',
            block: '$fence',
            from: [2, deckY + 1, 6],
            to: [length - 3, deckY + 1, 6],
          },
          ...[4, 10, 16, 22].flatMap((x) => [
            column('$frame', [x, deckY + 1, 2], 2),
            column('$frame', [x, deckY + 1, 6], 2),
          ]),
        ],
      },
      {
        id: 'lamps',
        phase: 'attached',
        ops: [
          set('$light', [4, deckY + 3, 2]),
          set('$light', [10, deckY + 3, 2]),
          set('$light', [16, deckY + 3, 2]),
          set('$light', [22, deckY + 3, 2]),
          set('$light', [4, deckY + 3, 6]),
          set('$light', [10, deckY + 3, 6]),
          set('$light', [16, deckY + 3, 6]),
          set('$light', [22, deckY + 3, 6]),
        ],
      },
      {
        id: 'approaches',
        phase: 'solid',
        ops: [
          {
            op: 'stairs_run',
            block: '$stair',
            from: [0, deckY, 4],
            steps: 5,
            direction: 'east',
            ascent: 'down',
          },
          {
            op: 'stairs_run',
            block: '$stair',
            from: [length - 1, deckY, 4],
            steps: 5,
            direction: 'west',
            ascent: 'down',
          },
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function wall(style: Style): BuildPlan {
  const length = 33;
  const depth = 7;
  const size: [number, number, number] = [length, 9, depth];
  const raw = {
    version: 1,
    meta: {
      name: 'Castle Wall',
      style: style.label,
      notes: 'Template fallback: crenellated curtain wall with a gate passage and a lit walkway.',
      author: 'BlockSmith',
    },
    size,
    palette: paletteFor(style),
    components: [
      {
        id: 'foundation',
        phase: 'foundation',
        ops: [fill('$foundation', [0, 0, 0], [length - 1, 0, depth - 1])],
      },
      {
        id: 'gate_clear',
        phase: 'clear',
        ops: [{ op: 'clear', from: [15, 1, 0], to: [17, 5, depth - 1] }],
      },
      {
        id: 'wall',
        phase: 'solid',
        ops: [
          box('$wall', [0, 1, 1], [length - 1, 4, depth - 2], true),
          { op: 'arch', block: '$accent', at: [15, 1, 1], width: 3, height: 3, axis: 'x' },
          fill('$floor', [0, 5, 1], [length - 1, 5, depth - 2]),
        ],
      },
      {
        id: 'battlements',
        phase: 'solid',
        ops: [
          {
            op: 'battlements',
            block: '$accent',
            from: [0, 5, 1],
            to: [length - 1, 5, depth - 2],
            height: 2,
            spacing: 2,
          },
          column('$frame', [14, 1, 1], 7, '$foundation'),
          column('$frame', [18, 1, 1], 7, '$foundation'),
          column('$frame', [14, 1, depth - 2], 7, '$foundation'),
          column('$frame', [18, 1, depth - 2], 7, '$foundation'),
        ],
      },
      {
        id: 'lights',
        phase: 'attached',
        ops: [
          set('$light', [4, 6, 1]),
          set('$light', [12, 6, 1]),
          set('$light', [20, 6, 1]),
          set('$light', [28, 6, 1]),
          set('$light', [4, 6, depth - 2]),
          set('$light', [12, 6, depth - 2]),
          set('$light', [20, 6, depth - 2]),
          set('$light', [28, 6, depth - 2]),
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function bunker(style: Style): BuildPlan {
  const width = 14;
  const depth = 14;
  const wallTop = 4;
  const size: [number, number, number] = [width, 8, depth];
  const midX = Math.floor(width / 2);
  const raw = {
    version: 1,
    meta: {
      name: 'Reinforced Bunker',
      style: style.label,
      notes:
        'Template fallback: flat-roofed concrete shelter with parapet, slit windows and interior lights.',
      author: 'BlockSmith',
    },
    size,
    palette: paletteFor(style),
    components: [
      {
        id: 'foundation',
        phase: 'foundation',
        ops: [fill('$foundation', [0, 0, 0], [width - 1, 0, depth - 1])],
      },
      {
        id: 'floor',
        phase: 'solid',
        ops: [fill('$floor', [1, 0, 1], [width - 2, 0, depth - 2])],
      },
      {
        id: 'shell',
        phase: 'solid',
        ops: [
          box('$wall', [0, 1, 0], [width - 1, wallTop, depth - 1], true),
          column('$accent', [0, 1, 0], wallTop, '$foundation'),
          column('$accent', [width - 1, 1, 0], wallTop, '$foundation'),
          column('$accent', [0, 1, depth - 1], wallTop, '$foundation'),
          column('$accent', [width - 1, 1, depth - 1], wallTop, '$foundation'),
        ],
      },
      {
        id: 'roof',
        phase: 'solid',
        ops: [
          {
            op: 'flat_roof_with_parapet',
            block: '$wall',
            from: [0, wallTop + 1, 0],
            to: [width - 1, wallTop + 1, depth - 1],
            parapet: '$accent',
            height: 1,
          },
          set('minecraft:iron_block', [width - 2, wallTop + 1, 1]),
        ],
      },
      {
        id: 'openings',
        phase: 'attached',
        ops: [
          {
            op: 'door',
            block: '$door',
            at: [midX, 1, depth - 1],
            facing: 'south',
            hinge: 'left',
            open: false,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 3, depth - 1],
            to: [width - 3, 3, depth - 1],
            spacing: 4,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [2, 3, 0],
            to: [width - 3, 3, 0],
            spacing: 4,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [0, 3, 2],
            to: [0, 3, depth - 3],
            spacing: 4,
            height: 1,
          },
          {
            op: 'window_row',
            block: '$glass',
            from: [width - 1, 3, 2],
            to: [width - 1, 3, depth - 3],
            spacing: 4,
            height: 1,
          },
        ],
      },
      {
        id: 'interior',
        phase: 'attached',
        ops: [
          { op: 'bed', block: '$bed', at: [2, 1, 2], facing: 'south' },
          set('minecraft:chest[facing=east]', [width - 2, 1, 2]),
          set('minecraft:chest[facing=east]', [width - 2, 1, 3]),
          set('minecraft:crafting_table', [2, 1, depth - 3]),
          set('$light', [midX, wallTop, midX]),
          set('$light', [2, wallTop, depth - 3]),
          set('$light', [width - 3, wallTop, depth - 3]),
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function farm(style: Style, allowFluids: boolean): BuildPlan {
  const size: [number, number, number] = [21, 8, 21];
  const waterBlock = allowFluids ? '$water' : 'minecraft:blue_stained_glass';
  const cropOps: Op[] = [];
  for (const startX of [2, 12]) {
    for (let row = 0; row < 8; row++) {
      for (let offset = 0; offset < 7; offset++) {
        cropOps.push({
          op: 'set',
          block: 'minecraft:wheat[age=7]',
          at: [startX + offset, 2, 2 + row * 2],
        } as Op);
      }
    }
  }
  const raw = {
    version: 1,
    meta: {
      name: 'Farm Plot',
      style: style.label,
      notes:
        'Template fallback: fenced farm with irrigated wheat rows, a gate and a small storage corner.',
      author: 'BlockSmith',
    },
    size,
    palette: paletteFor(style, allowFluids),
    components: [
      {
        id: 'ground',
        phase: 'foundation',
        ops: [
          fill('$soil', [0, 0, 0], [20, 0, 20]),
          fill('minecraft:grass_block', [0, 0, 0], [20, 0, 0]),
          fill('minecraft:grass_block', [0, 0, 20], [20, 0, 20]),
          fill('minecraft:grass_block', [0, 0, 1], [0, 0, 19]),
          fill('minecraft:grass_block', [20, 0, 1], [20, 0, 19]),
          fill('minecraft:farmland[moisture=7]', [1, 1, 1], [19, 1, 19]),
          fill(waterBlock, [9, 1, 1], [11, 1, 19]),
        ],
      },
      {
        id: 'crops',
        phase: 'attached',
        ops: cropOps,
      },
      {
        id: 'fence',
        phase: 'solid',
        ops: [
          { op: 'fence_line', block: '$fence', from: [0, 1, 0], to: [20, 1, 0] },
          { op: 'fence_line', block: '$fence', from: [0, 1, 20], to: [20, 1, 20] },
          { op: 'fence_line', block: '$fence', from: [0, 1, 0], to: [0, 1, 20] },
          { op: 'fence_line', block: '$fence', from: [20, 1, 0], to: [20, 1, 20] },
          set('$gate', [10, 1, 20]),
          set('minecraft:chest[facing=south]', [18, 1, 18]),
          set('minecraft:crafting_table', [17, 1, 18]),
          set('$light', [18, 2, 17]),
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

function fountain(style: Style, allowFluids: boolean): BuildPlan {
  const waterBlock = allowFluids ? '$water' : 'minecraft:blue_stained_glass';
  const raw = {
    version: 1,
    meta: {
      name: 'Town Fountain',
      style: style.label,
      notes: 'Template fallback: circular plaza fountain with a central pillar and lanterns.',
      author: 'BlockSmith',
    },
    size: [15, 9, 15],
    palette: paletteFor(style, allowFluids),
    components: [
      {
        id: 'plaza',
        phase: 'foundation',
        ops: [fill('$foundation', [0, 0, 0], [14, 0, 14])],
      },
      {
        id: 'basin',
        phase: 'solid',
        ops: [
          {
            op: 'cylinder',
            block: '$accent',
            base: [7, 1, 7],
            radius: 4,
            height: 2,
            axis: 'y',
            hollow: true,
          },
          {
            op: 'circle',
            block: waterBlock,
            center: [7, 1, 7],
            radius: 3,
            axis: 'y',
            hollow: false,
          },
        ],
      },
      {
        id: 'centre',
        phase: 'solid',
        ops: [
          column('$accent', [7, 1, 7], 4, '$frame'),
          { op: 'dome', block: '$accent', center: [7, 5, 7], radius: 2, hollow: true },
          set('$light', [7, 5, 7]),
        ],
      },
      {
        id: 'lights',
        phase: 'attached',
        ops: [
          set('$light', [1, 1, 1]),
          set('$light', [13, 1, 1]),
          set('$light', [1, 1, 13]),
          set('$light', [13, 1, 13]),
          {
            op: 'floor_pattern',
            blocks: ['$foundation', '$accent'],
            from: [0, 0, 0],
            to: [2, 0, 2],
            pattern: 'checker',
            axis: 'x',
          },
        ],
      },
    ],
  };
  return BuildPlanSchema.parse(raw) as BuildPlan;
}

export function generateTemplatePlan(prompt: string, options: TemplateOptions = {}): BuildPlan {
  const kind = selectTemplate(prompt);
  const style = detectStyle(prompt);
  const allowFluids = options.allowFluids ?? false;
  switch (kind) {
    case 'tower':
      return tower(style);
    case 'bridge':
      return bridge(style);
    case 'wall':
      return wall(style);
    case 'bunker':
      return bunker(style);
    case 'farm':
      return farm(style, allowFluids);
    case 'fountain':
      return fountain(style, allowFluids);
    case 'house':
    default:
      return house(style, allowFluids);
  }
}

export function templateDescription(prompt: string): string {
  const kind = selectTemplate(prompt);
  const labels: Record<TemplateKind, string> = {
    house: 'cottage',
    tower: 'watchtower',
    bridge: 'stone bridge',
    wall: 'castle wall',
    bunker: 'reinforced bunker',
    farm: 'farm plot',
    fountain: 'town fountain',
  };
  return labels[kind];
}
