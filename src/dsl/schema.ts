import { z } from 'zod';
import type { ROTATIONS } from './constants.js';
import { DIRECTIONS, PHASES } from './constants.js';

export const Vec3Schema = z.tuple([z.number().int(), z.number().int(), z.number().int()]);
export const PositiveVec3Schema = z.tuple([
  z.number().int().positive(),
  z.number().int().positive(),
  z.number().int().positive(),
]);

export const BlockSpecSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(
    /^(\$[a-z0-9_]+|[a-z0-9_]+(:[a-z0-9_]+(\[[a-z0-9_]+=[a-z0-9_]+(,[a-z0-9_]+=[a-z0-9_]+)*\])?)?)$/,
    'block must be a block id, a block state, or a palette reference like $wall',
  );

export const FillModeSchema = z.enum(['solid', 'hollow', 'outline']);

const FillOpSchema = z.object({
  op: z.literal('fill'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  mode: FillModeSchema.default('solid'),
});

const BoxOpSchema = z.object({
  op: z.literal('box'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  hollow: z.boolean().default(false),
});

const SetOpSchema = z.object({
  op: z.literal('set'),
  block: BlockSpecSchema,
  at: Vec3Schema,
});

const LineOpSchema = z.object({
  op: z.literal('line'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
});

const CircleOpSchema = z.object({
  op: z.literal('circle'),
  block: BlockSpecSchema,
  center: Vec3Schema,
  radius: z.number().int().min(1).max(64),
  axis: z.enum(['x', 'y', 'z']).default('y'),
  hollow: z.boolean().default(false),
});

const CylinderOpSchema = z.object({
  op: z.literal('cylinder'),
  block: BlockSpecSchema,
  base: Vec3Schema,
  radius: z.number().int().min(1).max(64),
  height: z.number().int().min(1).max(256),
  axis: z.enum(['x', 'y', 'z']).default('y'),
  hollow: z.boolean().default(false),
});

const EllipsoidOpSchema = z.object({
  op: z.literal('ellipsoid'),
  block: BlockSpecSchema,
  center: Vec3Schema,
  radii: PositiveVec3Schema,
  hollow: z.boolean().default(false),
  half: z.enum(['none', 'top', 'bottom']).default('none'),
});

const DomeOpSchema = z.object({
  op: z.literal('dome'),
  block: BlockSpecSchema,
  center: Vec3Schema,
  radius: z.number().int().min(1).max(64),
  hollow: z.boolean().default(false),
});

const PyramidOpSchema = z.object({
  op: z.literal('pyramid'),
  block: BlockSpecSchema,
  base: Vec3Schema,
  size: z.number().int().min(1).max(128),
  height: z.number().int().min(1).max(128),
  hollow: z.boolean().default(false),
});

const ClearOpSchema = z.object({
  op: z.literal('clear'),
  from: Vec3Schema,
  to: Vec3Schema,
});

const ReplaceOpSchema = z.object({
  op: z.literal('replace'),
  from: Vec3Schema,
  to: Vec3Schema,
  match: z.string().min(1),
  block: BlockSpecSchema,
});

export const DoorParamsSchema = z.object({
  op: z.literal('door'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  facing: z.enum(DIRECTIONS),
  hinge: z.enum(['left', 'right']).default('left'),
  open: z.boolean().default(false),
});

export const BedParamsSchema = z.object({
  op: z.literal('bed'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  facing: z.enum(DIRECTIONS),
});

export const WindowRowParamsSchema = z.object({
  op: z.literal('window_row'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  spacing: z.number().int().min(1).max(16).default(2),
  height: z.number().int().min(1).max(8).default(1),
});

export const GableRoofParamsSchema = z.object({
  op: z.literal('gable_roof'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  axis: z.enum(['x', 'z']).default('x'),
  overhang: z.number().int().min(0).max(8).default(0),
  hollow: z.boolean().default(false),
});

export const HipRoofParamsSchema = z.object({
  op: z.literal('hip_roof'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  overhang: z.number().int().min(0).max(8).default(0),
  hollow: z.boolean().default(false),
});

export const FlatRoofParamsSchema = z.object({
  op: z.literal('flat_roof_with_parapet'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  parapet: BlockSpecSchema.optional(),
  height: z.number().int().min(1).max(8).default(1),
});

export const BattlementsParamsSchema = z.object({
  op: z.literal('battlements'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
  height: z.number().int().min(1).max(8).default(1),
  spacing: z.number().int().min(2).max(8).default(2),
});

export const StairsRunParamsSchema = z.object({
  op: z.literal('stairs_run'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  steps: z.number().int().min(1).max(128),
  direction: z.enum(DIRECTIONS),
  ascent: z.enum(['up', 'down']).default('up'),
});

export const SpiralStairsParamsSchema = z.object({
  op: z.literal('spiral_stairs'),
  block: BlockSpecSchema,
  center: Vec3Schema,
  radius: z.number().int().min(1).max(32),
  height: z.number().int().min(1).max(256),
  clockwise: z.boolean().default(true),
  pillar: BlockSpecSchema.optional(),
});

export const ArchParamsSchema = z.object({
  op: z.literal('arch'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  width: z.number().int().min(1).max(32),
  height: z.number().int().min(1).max(32),
  axis: z.enum(['x', 'z']).default('x'),
});

export const ColumnParamsSchema = z.object({
  op: z.literal('column'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  height: z.number().int().min(1).max(256),
  base: BlockSpecSchema.optional(),
  capital: BlockSpecSchema.optional(),
});

export const FenceLineParamsSchema = z.object({
  op: z.literal('fence_line'),
  block: BlockSpecSchema,
  from: Vec3Schema,
  to: Vec3Schema,
});

export const FloorPatternParamsSchema = z.object({
  op: z.literal('floor_pattern'),
  blocks: z.tuple([BlockSpecSchema, BlockSpecSchema]),
  from: Vec3Schema,
  to: Vec3Schema,
  pattern: z.enum(['checker', 'stripes']).default('checker'),
  axis: z.enum(['x', 'z']).default('x'),
});

export const ChimneyParamsSchema = z.object({
  op: z.literal('chimney'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  height: z.number().int().min(1).max(128),
  cap: BlockSpecSchema.optional(),
});

export const BalconyParamsSchema = z.object({
  op: z.literal('balcony'),
  block: BlockSpecSchema,
  at: Vec3Schema,
  width: z.number().int().min(1).max(32),
  depth: z.number().int().min(1).max(32),
  facing: z.enum(DIRECTIONS),
  rail: BlockSpecSchema.optional(),
});

export interface RepeatOp {
  op: 'repeat';
  count: number;
  offset: [number, number, number];
  ops: Op[];
}

export interface MirrorOp {
  op: 'mirror';
  axis: 'x' | 'z';
  around: number;
  ops: Op[];
}

export interface StampOp {
  op: 'stamp';
  component: string;
  at: [number, number, number];
  rotate: 0 | 90 | 180 | 270;
  mirror?: 'x' | 'z';
}

export const RepeatOpSchema: z.ZodType<RepeatOp, z.ZodTypeDef, unknown> = z.object({
  op: z.literal('repeat'),
  count: z.number().int().min(1).max(256),
  offset: Vec3Schema,
  ops: z.array(z.lazy(() => OpSchema)),
});

export const MirrorOpSchema: z.ZodType<MirrorOp, z.ZodTypeDef, unknown> = z.object({
  op: z.literal('mirror'),
  axis: z.enum(['x', 'z']),
  around: z.number().int(),
  ops: z.array(z.lazy(() => OpSchema)),
});

export const StampOpSchema = z.object({
  op: z.literal('stamp'),
  component: z.string().min(1).max(80),
  at: Vec3Schema,
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  mirror: z.enum(['x', 'z']).optional(),
});

const NonRecursiveOpSchema = z.discriminatedUnion('op', [
  FillOpSchema,
  BoxOpSchema,
  SetOpSchema,
  LineOpSchema,
  CircleOpSchema,
  CylinderOpSchema,
  EllipsoidOpSchema,
  DomeOpSchema,
  PyramidOpSchema,
  ClearOpSchema,
  ReplaceOpSchema,
  DoorParamsSchema,
  BedParamsSchema,
  WindowRowParamsSchema,
  GableRoofParamsSchema,
  HipRoofParamsSchema,
  FlatRoofParamsSchema,
  BattlementsParamsSchema,
  StairsRunParamsSchema,
  SpiralStairsParamsSchema,
  ArchParamsSchema,
  ColumnParamsSchema,
  FenceLineParamsSchema,
  FloorPatternParamsSchema,
  ChimneyParamsSchema,
  BalconyParamsSchema,
]);

export type Op = z.infer<typeof NonRecursiveOpSchema> | RepeatOp | MirrorOp | StampOp;

export const OpSchema: z.ZodType<Op, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.union([NonRecursiveOpSchema, RepeatOpSchema, MirrorOpSchema, StampOpSchema]),
);

export const ComponentSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().max(120).optional(),
  phase: z.enum(PHASES).default('solid'),
  ops: z.array(OpSchema).min(1).max(500),
});

export const TerrainSchema = z.object({
  mode: z.enum(['flatten', 'adapt', 'none']).default('flatten'),
  foundationBlock: BlockSpecSchema.optional(),
  foundationDepth: z.number().int().min(0).max(32).default(5),
});

export const PlanMetaSchema = z.object({
  name: z.string().min(1).max(80),
  style: z.string().max(80).optional(),
  notes: z.string().max(1000).optional(),
  author: z.string().max(80).optional(),
});

export const BuildPlanSchema = z.object({
  version: z.literal(1),
  meta: PlanMetaSchema,
  size: PositiveVec3Schema,
  terrain: TerrainSchema.optional(),
  palette: z.record(z.string().min(1).max(60), BlockSpecSchema),
  components: z.array(ComponentSchema).min(1).max(80),
});

export const DesignBriefComponentSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().max(120),
  phase: z.enum(['foundation', 'solid', 'attached']),
  description: z.string().max(600),
});

export const DesignBriefSchema = z.object({
  name: z.string().min(1).max(80),
  style: z.string().max(80),
  size: PositiveVec3Schema,
  palette: z.record(z.string(), BlockSpecSchema),
  components: z.array(DesignBriefComponentSchema).min(1).max(12),
  features: z.array(z.string().max(200)).max(20).default([]),
  notes: z.string().max(1500).default(''),
});

export const ComponentPatchSchema = z.object({
  components: z.array(ComponentSchema).max(20),
  remove: z.array(z.string()).max(20).default([]),
  notes: z.string().max(800).default(''),
});

export type BuildPlan = z.infer<typeof BuildPlanSchema>;
export type BuildPlanInput = z.input<typeof BuildPlanSchema>;
export type Component = z.infer<typeof ComponentSchema>;
export type ComponentInput = z.input<typeof ComponentSchema>;
export type PlanSize = BuildPlan['size'];
export type Terrain = z.infer<typeof TerrainSchema>;
export type DesignBrief = z.infer<typeof DesignBriefSchema>;
export type ComponentPatch = z.infer<typeof ComponentPatchSchema>;
export type Rotation = (typeof ROTATIONS)[number];

export type DoorParams = z.infer<typeof DoorParamsSchema>;
export type BedParams = z.infer<typeof BedParamsSchema>;
export type WindowRowParams = z.infer<typeof WindowRowParamsSchema>;
export type GableRoofParams = z.infer<typeof GableRoofParamsSchema>;
export type HipRoofParams = z.infer<typeof HipRoofParamsSchema>;
export type FlatRoofParams = z.infer<typeof FlatRoofParamsSchema>;
export type BattlementsParams = z.infer<typeof BattlementsParamsSchema>;
export type StairsRunParams = z.infer<typeof StairsRunParamsSchema>;
export type SpiralStairsParams = z.infer<typeof SpiralStairsParamsSchema>;
export type ArchParams = z.infer<typeof ArchParamsSchema>;
export type ColumnParams = z.infer<typeof ColumnParamsSchema>;
export type FenceLineParams = z.infer<typeof FenceLineParamsSchema>;
export type FloorPatternParams = z.infer<typeof FloorPatternParamsSchema>;
export type ChimneyParams = z.infer<typeof ChimneyParamsSchema>;
export type BalconyParams = z.infer<typeof BalconyParamsSchema>;

export const MACRO_OPS = [
  'door',
  'bed',
  'window_row',
  'gable_roof',
  'hip_roof',
  'flat_roof_with_parapet',
  'battlements',
  'stairs_run',
  'spiral_stairs',
  'arch',
  'column',
  'fence_line',
  'floor_pattern',
  'chimney',
  'balcony',
] as const;

export type MacroOpName = (typeof MACRO_OPS)[number];
