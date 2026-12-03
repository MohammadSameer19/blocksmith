import { blockIdOfState, blockName, isAirId } from '../dsl/block.js';
import type { Vec3 } from '../util/vec.js';
import type { VoxelMap } from './types.js';

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@%&*+=<>/\\^~$?!';

export interface AsciiOptions {
  maxLayers?: number;
  includeLegend?: boolean;
  emptyChar?: string;
}

export interface AsciiDump {
  text: string;
  legend: Record<string, string>;
  layers: Array<{ y: number; text: string }>;
}

function buildLegend(voxels: VoxelMap): Record<string, string> {
  const ids = new Set<string>();
  for (const voxel of voxels.values()) {
    if (isAirId(blockIdOfState(voxel.state))) continue;
    ids.add(blockName(blockIdOfState(voxel.state)));
  }
  const names = [...ids].sort();
  const legend: Record<string, string> = {};
  names.forEach((name, index) => {
    legend[name] = GLYPHS[index % GLYPHS.length] as string;
  });
  return legend;
}

export function renderAscii(voxels: VoxelMap, size: Vec3, options: AsciiOptions = {}): AsciiDump {
  const emptyChar = options.emptyChar ?? '.';
  const legendById = buildLegend(voxels);
  const byY = new Map<number, Map<string, string>>();
  for (const [key, voxel] of voxels) {
    const [x, y, z] = key.split(',').map(Number) as Vec3;
    if (isAirId(blockIdOfState(voxel.state))) continue;
    if (!byY.has(y)) byY.set(y, new Map());
    byY.get(y)!.set(`${x},${z}`, legendById[blockName(blockIdOfState(voxel.state))] ?? '?');
  }
  let layers = [...byY.keys()].sort((a, b) => a - b);
  const maxLayers = options.maxLayers ?? 12;
  if (layers.length > maxLayers) {
    const step = layers.length / maxLayers;
    layers = Array.from(
      { length: maxLayers },
      (_, index) => layers[Math.floor(index * step)] as number,
    );
  }
  const rendered: Array<{ y: number; text: string }> = [];
  for (const y of layers) {
    const cells = byY.get(y)!;
    const lines: string[] = [`y=${y}`];
    const header = [
      '    ',
      ...Array.from({ length: size[0] }, (_, x) => String(x % 10)).join(''),
    ].join('');
    lines.push(header);
    for (let z = 0; z < size[2]; z++) {
      let row = `${String(z).padStart(3, ' ')} `;
      for (let x = 0; x < size[0]; x++) {
        row += cells.get(`${x},${z}`) ?? emptyChar;
      }
      lines.push(row);
    }
    rendered.push({ y, text: lines.join('\n') });
  }

  const legendText =
    options.includeLegend === false
      ? ''
      : `Legend: ${emptyChar} air  ${Object.entries(legendById)
          .map(([name, glyph]) => `${glyph} ${name}`)
          .join('  ')}`;
  const text = [legendText, ...rendered.map((layer) => layer.text)].filter(Boolean).join('\n\n');
  return { text, legend: legendById, layers: rendered };
}

export function summarizeVoxels(voxels: VoxelMap, size: Vec3): string {
  const counts = new Map<string, number>();
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [key, voxel] of voxels) {
    const y = Number(key.split(',')[1]);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    if (isAirId(blockIdOfState(voxel.state))) continue;
    const name = blockName(blockIdOfState(voxel.state));
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ');
  return `size ${size.join('x')}, layers ${Number.isFinite(minY) ? minY : 0}-${Number.isFinite(maxY) ? maxY : 0}, top blocks: ${top}`;
}
