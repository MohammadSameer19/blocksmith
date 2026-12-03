import { type BlockWriter } from '../writer.js';
import type { ArchParams, ColumnParams, StairsRunParams, SpiralStairsParams } from '../schema.js';
import { CARDINAL_VECTORS, cardinalFromVector, oppositeCardinal } from '../../util/vec.js';

export function stairsRun(ctx: BlockWriter, params: StairsRunParams): void {
  const direction = CARDINAL_VECTORS[params.direction];
  const facing = params.ascent === 'up' ? params.direction : oppositeCardinal(params.direction);
  for (let step = 0; step < params.steps; step++) {
    const y = params.from[1] + (params.ascent === 'up' ? step : -step);
    ctx.writeState(
      params.from[0] + direction[0] * step,
      y,
      params.from[2] + direction[2] * step,
      params.block,
      { facing, half: 'bottom', shape: 'straight' },
    );
  }
}

export function spiralStairs(ctx: BlockWriter, params: SpiralStairsParams): void {
  const [cx, cy, cz] = params.center;
  const stepsPerTurn = Math.max(4, Math.round(params.radius * Math.PI));
  const directionSign = params.clockwise ? 1 : -1;
  for (let level = 0; level < params.height; level++) {
    const angle = (directionSign * (level * (Math.PI * 2))) / stepsPerTurn;
    const x = cx + Math.round(Math.cos(angle) * params.radius);
    const z = cz + Math.round(Math.sin(angle) * params.radius);
    const tangentX = -Math.sin(angle) * directionSign;
    const tangentZ = Math.cos(angle) * directionSign;
    const facing = cardinalFromVector(tangentX, tangentZ);
    ctx.writeState(x, cy + level, z, params.block, {
      facing,
      half: 'bottom',
      shape: 'straight',
    });
  }
  if (params.pillar) {
    for (let level = 0; level < params.height; level++) {
      ctx.write(cx, cy + level, cz, params.pillar);
    }
  }
}

export function arch(ctx: BlockWriter, params: ArchParams): void {
  const [x, y, z] = params.at;
  const width = params.width;
  const radius = (width - 1) / 2;
  for (let offset = 0; offset < width; offset++) {
    const arcHeight = Math.round(Math.sqrt(Math.max(0, radius ** 2 - (offset - radius) ** 2)));
    const px = params.axis === 'x' ? x + offset : x;
    const pz = params.axis === 'x' ? z : z + offset;
    for (let leg = 0; leg < params.height; leg++) {
      ctx.write(px, y + leg, pz, params.block);
    }
    ctx.write(px, y + params.height + arcHeight, pz, params.block);
  }
}

export function column(ctx: BlockWriter, params: ColumnParams): void {
  const [x, y, z] = params.at;
  for (let level = 0; level < params.height; level++) {
    const isBase = level === 0 && params.base;
    const isCapital = level === params.height - 1 && params.capital;
    const block = isCapital ? params.capital! : isBase ? params.base! : params.block;
    ctx.write(x, y + level, z, block);
  }
}
