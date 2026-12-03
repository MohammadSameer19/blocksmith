import { fill, line3d, type BlockWriter } from '../writer.js';
import type {
  BalconyParams,
  ChimneyParams,
  FenceLineParams,
  FloorPatternParams,
  WindowRowParams,
} from '../schema.js';
import { CARDINAL_VECTORS } from '../../util/vec.js';
import { BlockSmithError } from '../../util/errors.js';

export function windowRow(ctx: BlockWriter, params: WindowRowParams): void {
  const [x0, y0, z0] = params.from;
  const [x1, , z1] = params.to;
  const horizontal = x0 === x1 ? 'z' : z0 === z1 ? 'x' : null;
  if (!horizontal) {
    throw new BlockSmithError(
      'MACRO_PARAMS',
      'window_row needs a straight row along x or z (equal x or equal z)',
    );
  }
  const start = horizontal === 'x' ? Math.min(x0, x1) : Math.min(z0, z1);
  const end = horizontal === 'x' ? Math.max(x0, x1) : Math.max(z0, z1);
  for (let position = start; position <= end; position += params.spacing) {
    for (let dy = 0; dy < params.height; dy++) {
      if (horizontal === 'x') ctx.write(position, y0 + dy, z0, params.block);
      else ctx.write(x0, y0 + dy, position, params.block);
    }
  }
}

export function floorPattern(ctx: BlockWriter, params: FloorPatternParams): void {
  const y = params.from[1];
  const minX = Math.min(params.from[0], params.to[0]);
  const maxX = Math.max(params.from[0], params.to[0]);
  const minZ = Math.min(params.from[2], params.to[2]);
  const maxZ = Math.max(params.from[2], params.to[2]);
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const index =
        params.pattern === 'checker' ? (x + z) % 2 : params.axis === 'x' ? z % 2 : x % 2;
      ctx.write(x, y, z, index === 0 ? params.blocks[0] : params.blocks[1]);
    }
  }
}

export function chimney(ctx: BlockWriter, params: ChimneyParams): void {
  const [x, y, z] = params.at;
  for (let level = 0; level < params.height; level++) {
    ctx.write(
      x,
      y + level,
      z,
      level === params.height - 1 && params.cap ? params.cap : params.block,
    );
  }
}

export function balcony(ctx: BlockWriter, params: BalconyParams): void {
  const direction = CARDINAL_VECTORS[params.facing];
  const perpendicular: [number, number] = [direction[2], direction[0]];
  const half = Math.floor(params.width / 2);
  const [x, y, z] = params.at;
  for (let depth = 1; depth <= params.depth; depth++) {
    for (let offset = -half; offset <= half; offset++) {
      ctx.write(
        x + direction[0] * depth + perpendicular[0] * offset,
        y,
        z + direction[2] * depth + perpendicular[1] * offset,
        params.block,
      );
    }
  }
  if (params.rail) {
    for (let depth = 1; depth <= params.depth; depth++) {
      for (let offset = -half; offset <= half; offset++) {
        const onOuter = depth === params.depth || Math.abs(offset) === half;
        if (!onOuter) continue;
        ctx.write(
          x + direction[0] * depth + perpendicular[0] * offset,
          y + 1,
          z + direction[2] * depth + perpendicular[1] * offset,
          params.rail,
        );
      }
    }
  }
}

export function fenceLine(ctx: BlockWriter, params: FenceLineParams): void {
  line3d(ctx, params.block, params.from, params.to);
}

export function platform(
  ctx: BlockWriter,
  from: [number, number, number],
  to: [number, number, number],
  block: string,
): void {
  fill(ctx, block, from, to, 'solid');
}
