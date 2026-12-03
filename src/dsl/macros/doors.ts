import type { BlockWriter } from '../writer.js';
import type { BedParams, DoorParams } from '../schema.js';
import { CARDINAL_VECTORS } from '../../util/vec.js';

export function door(ctx: BlockWriter, params: DoorParams): void {
  const [x, y, z] = params.at;
  const base = {
    facing: params.facing,
    hinge: params.hinge,
    open: String(params.open),
  };
  ctx.writeState(x, y, z, params.block, { ...base, half: 'lower' });
  ctx.writeState(x, y + 1, z, params.block, { ...base, half: 'upper' });
}

export function bed(ctx: BlockWriter, params: BedParams): void {
  const [x, y, z] = params.at;
  const direction = CARDINAL_VECTORS[params.facing];
  ctx.writeState(x, y, z, params.block, { facing: params.facing, part: 'foot' });
  ctx.writeState(x + direction[0], y, z + direction[2], params.block, {
    facing: params.facing,
    part: 'head',
  });
}
