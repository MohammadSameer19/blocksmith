export const PHASES = ['clear', 'foundation', 'solid', 'attached', 'fluid'] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_ORDER: Record<Phase, number> = {
  clear: 0,
  foundation: 1,
  solid: 2,
  attached: 3,
  fluid: 4,
};

export const DIRECTIONS = ['north', 'east', 'south', 'west'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const ROTATIONS = [0, 90, 180, 270] as const;
export type Rotation = (typeof ROTATIONS)[number];

export const MAX_PLAN_VERSION = 1;
