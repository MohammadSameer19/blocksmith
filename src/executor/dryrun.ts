import type { BuildPlan } from '../dsl/schema.js';
import type { Rotation } from '../dsl/constants.js';
import type { BlockRegistry } from '../dsl/block.js';
import { voxelizePlan } from '../dsl/voxelize.js';
import { compilePlan, renderCommandScript, type CompiledPlan } from './compiler.js';
import { prepareTerrain } from './terrain.js';
import type { Vec3 } from '../util/vec.js';

export interface DryRunOptions {
  origin: Vec3;
  rotation: Rotation;
  fillLimit: number;
  maxBlocks: number;
  allowFluids: boolean;
  includeTerrain?: boolean;
}

export interface DryRunResult {
  compiled: CompiledPlan;
  script: string;
  terrainCommands: string[];
  totalCommands: number;
  warnings: string[];
}

/**
 * Compile a plan into a reviewable command script. Terrain preparation is
 * included by default so the script matches what the executor would run.
 */
export function dryRunPlan(
  plan: BuildPlan,
  registry: BlockRegistry,
  options: DryRunOptions,
): DryRunResult {
  const voxelized = voxelizePlan(plan, {
    registry,
    maxBlocks: options.maxBlocks,
    allowFluids: options.allowFluids,
  });
  const errors = voxelized.issues.filter((issue) => issue.severity === 'error');
  if (errors.length > 0) {
    throw new Error(
      `The plan did not voxelize: ${errors
        .slice(0, 6)
        .map((issue) => issue.message)
        .join('; ')}`,
    );
  }
  const warnings = voxelized.issues
    .filter((issue) => issue.severity === 'warning')
    .map((issue) => issue.message);
  const compiled = compilePlan(plan, voxelized.voxels, {
    origin: options.origin,
    rotation: options.rotation,
    fillLimit: options.fillLimit,
    replace: true,
  });
  const terrain =
    options.includeTerrain === false
      ? {
          commands: [] as string[],
          warnings: [] as string[],
          foundationDepth: 0,
          mode: 'none' as const,
        }
      : prepareTerrain(plan, compiled, { fillLimit: options.fillLimit });
  warnings.push(...terrain.warnings);
  const header = [
    `# BlockSmith dry run: ${plan.meta.name}`,
    `# size ${compiled.rotatedSize.join('x')} at origin ${compiled.origin.join(' ')} (rotation ${compiled.rotation}°)`,
    `# voxels ${compiled.totalBlocks}, build commands ${compiled.commands.length}, terrain commands ${terrain.commands.length}`,
    ...warnings.map((warning) => `# note: ${warning}`),
  ].join('\n');
  const terrainBlock =
    terrain.commands.length > 0
      ? `# phase: foundation (terrain)\n${terrain.commands.join('\n')}\n`
      : '';
  const script = `${header}\n${terrainBlock}${renderCommandScript(compiled)}`;
  return {
    compiled,
    script,
    terrainCommands: terrain.commands,
    totalCommands: compiled.commands.length + terrain.commands.length,
    warnings,
  };
}
