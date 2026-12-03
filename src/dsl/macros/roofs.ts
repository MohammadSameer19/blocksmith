import { fill, normalize, type BlockWriter } from '../writer.js';
import type {
  BattlementsParams,
  FlatRoofParams,
  GableRoofParams,
  HipRoofParams,
} from '../schema.js';
import type { Vec3 } from '../../util/vec.js';

export function gableRoof(ctx: BlockWriter, params: GableRoofParams): void {
  const { min, max } = normalize(params.from, params.to);
  const y = min[1];
  const overhang = params.overhang;
  const alongX = params.axis === 'x';
  const spanMin = alongX ? min[2] : min[0];
  const spanMax = alongX ? max[2] : max[0];
  const ridgeMin = (alongX ? min[0] : min[2]) - overhang;
  const ridgeMax = (alongX ? max[0] : max[2]) + overhang;
  const layers = Math.ceil((spanMax - spanMin + 1) / 2);

  for (let layer = 0; layer < layers; layer++) {
    const low = spanMin + layer;
    const high = spanMax - layer;
    if (low > high) break;
    const layerY = y + layer;
    const ridgeLow = layer === 0 ? ridgeMin : alongX ? min[0] : min[2];
    const ridgeHigh = layer === 0 ? ridgeMax : alongX ? max[0] : max[2];
    const from: Vec3 = alongX ? [ridgeLow, layerY, low] : [low, layerY, ridgeLow];
    const to: Vec3 = alongX ? [ridgeHigh, layerY, high] : [high, layerY, ridgeHigh];
    fill(ctx, params.block, from, to, params.hollow ? 'hollow' : 'solid');
  }
}

export function hipRoof(ctx: BlockWriter, params: HipRoofParams): void {
  const { min, max } = normalize(params.from, params.to);
  const y = min[1];
  const overhang = params.overhang;
  const lowX = min[0] - overhang;
  const lowZ = min[2] - overhang;
  const highX = max[0] + overhang;
  const highZ = max[2] + overhang;
  let inset = 0;
  while (lowX + inset <= highX - inset && lowZ + inset <= highZ - inset) {
    fill(
      ctx,
      params.block,
      [lowX + inset, y + inset, lowZ + inset],
      [highX - inset, y + inset, highZ - inset],
      params.hollow ? 'hollow' : 'solid',
    );
    inset++;
    if (inset > 128) break;
  }
}

export function flatRoofWithParapet(ctx: BlockWriter, params: FlatRoofParams): void {
  const { min, max } = normalize(params.from, params.to);
  const roofY = max[1];
  fill(ctx, params.block, [min[0], roofY, min[2]], [max[0], roofY, max[2]], 'solid');
  if (params.parapet) {
    for (let level = 1; level <= params.height; level++) {
      fill(
        ctx,
        params.parapet,
        [min[0], roofY + level, min[2]],
        [max[0], roofY + level, max[2]],
        'hollow',
      );
    }
  }
}

export function battlements(ctx: BlockWriter, params: BattlementsParams): void {
  const { min, max } = normalize(params.from, params.to);
  const y = max[1];
  const perimeter: Array<[number, number]> = [];
  for (let x = min[0]; x <= max[0]; x++) {
    perimeter.push([x, min[2]]);
    if (max[2] !== min[2]) perimeter.push([x, max[2]]);
  }
  for (let z = min[2] + 1; z < max[2]; z++) {
    perimeter.push([min[0], z]);
    if (max[0] !== min[0]) perimeter.push([max[0], z]);
  }
  perimeter.forEach(([x, z], index) => {
    if (index % params.spacing !== 0) return;
    for (let level = 1; level <= params.height; level++) {
      ctx.write(x, y + level, z, params.block);
    }
  });
}
