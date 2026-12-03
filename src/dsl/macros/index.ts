import type { BlockWriter } from '../writer.js';
import type { Op } from '../schema.js';
import { bed, door } from './doors.js';
import { battlements, flatRoofWithParapet, gableRoof, hipRoof } from './roofs.js';
import { arch, column, spiralStairs, stairsRun } from './stairs.js';
import { balcony, chimney, fenceLine, floorPattern, windowRow } from './decor.js';

/** Applies a macro op. Returns false when the op is not a macro. */
export function applyMacro(ctx: BlockWriter, op: Op): boolean {
  switch (op.op) {
    case 'door':
      door(ctx, op);
      return true;
    case 'bed':
      bed(ctx, op);
      return true;
    case 'window_row':
      windowRow(ctx, op);
      return true;
    case 'gable_roof':
      gableRoof(ctx, op);
      return true;
    case 'hip_roof':
      hipRoof(ctx, op);
      return true;
    case 'flat_roof_with_parapet':
      flatRoofWithParapet(ctx, op);
      return true;
    case 'battlements':
      battlements(ctx, op);
      return true;
    case 'stairs_run':
      stairsRun(ctx, op);
      return true;
    case 'spiral_stairs':
      spiralStairs(ctx, op);
      return true;
    case 'arch':
      arch(ctx, op);
      return true;
    case 'column':
      column(ctx, op);
      return true;
    case 'fence_line':
      fenceLine(ctx, op);
      return true;
    case 'floor_pattern':
      floorPattern(ctx, op);
      return true;
    case 'chimney':
      chimney(ctx, op);
      return true;
    case 'balcony':
      balcony(ctx, op);
      return true;
    default:
      return false;
  }
}
