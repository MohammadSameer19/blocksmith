import type { Phase } from '../dsl/constants.js';

export interface Voxel {
  state: string;
  phase: Phase;
}

export type VoxelMap = Map<string, Voxel>;

export interface VoxelStats {
  uniqueBlocks: number;
  totalBlocks: number;
  solidBlocks: number;
  airBlocks: number;
  perPhase: Record<Phase, number>;
  perBlock: Record<string, number>;
}
