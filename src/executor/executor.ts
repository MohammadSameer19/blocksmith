import type { BuildPlan } from '../dsl/schema.js';
import type { Phase } from '../dsl/constants.js';
import type { VoxelMap } from '../voxel/types.js';
import type { Logger } from '../util/logger.js';
import type { CommandRunner, VerificationResult, WorldReader } from './types.js';
import type { CompiledCommand, CompiledPlan } from './compiler.js';
import { planFootprint } from './compiler.js';
import { RateLimiter } from './throttle.js';
import { GameruleGuard } from './gamerules.js';
import { forceloadCommands, prepareTerrain } from './terrain.js';
import { sampleCompiled, verifySamples } from './verify.js';

export interface ExecutorOptions {
  runner: CommandRunner;
  world?: WorldReader;
  logger?: Logger;
  commandsPerSecond?: number;
  fillLimit?: number;
  maxCommandsPerBuild?: number;
  maxBuildTimeMs?: number;
  gameruleStatePath?: string;
}

export interface BuildProgress {
  phase: Phase;
  commandIndex: number;
  totalCommands: number;
  blocksPlaced: number;
  totalBlocks: number;
}

export interface BuildExecutionOptions {
  player: string;
  plan: BuildPlan;
  compiled: CompiledPlan;
  voxels: VoxelMap;
  verifySamples?: number;
  forceload?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: BuildProgress) => void;
  onPhase?: (phase: Phase, index: number, total: number) => void;
}

export interface BuildExecutionResult {
  ok: boolean;
  aborted: boolean;
  commandsTotal: number;
  commandsRun: number;
  terrainCommands: number;
  blocksPlaced: number;
  executed: CompiledCommand[];
  failedCommand?: CompiledCommand;
  error?: string;
  durationMs: number;
  verification?: VerificationResult;
  warnings: string[];
}

interface Job {
  command: string;
  phase: Phase;
  compiled?: CompiledCommand;
}

const UNLOADED_PATTERN = /not loaded|unloaded/i;

function describeResult(result: { raw: string[]; error?: string }): string {
  const text = result.error ?? result.raw.filter(Boolean).slice(-2).join(' | ');
  return text.slice(0, 300) || 'command failed without a response';
}

/**
 * Executes a compiled plan. Commands are paced, feedback is suppressed and
 * restored, and optional verification samples the world afterwards.
 */
export class BuildExecutor {
  readonly options: ExecutorOptions;
  private readonly limiter: RateLimiter;
  private readonly logger: Logger | undefined;

  constructor(options: ExecutorOptions) {
    this.options = options;
    this.logger = options.logger;
    this.limiter = new RateLimiter(options.commandsPerSecond ?? 10);
  }

  async execute(options: BuildExecutionOptions): Promise<BuildExecutionResult> {
    const started = Date.now();
    const warnings: string[] = [];
    const fillLimit = this.options.fillLimit ?? 32_768;
    const maxCommands = this.options.maxCommandsPerBuild ?? 4_000;
    const maxTimeMs = this.options.maxBuildTimeMs ?? 15 * 60 * 1000;

    const terrain = prepareTerrain(options.plan, options.compiled, { fillLimit });
    warnings.push(...terrain.warnings);
    const jobs: Job[] = [
      ...terrain.commands.map((command) => ({ command, phase: 'foundation' as Phase })),
      ...options.compiled.commands.map((command) => ({
        command: command.command,
        phase: command.phase,
        compiled: command,
      })),
    ];

    if (jobs.length > maxCommands) {
      return {
        ok: false,
        aborted: false,
        commandsTotal: jobs.length,
        commandsRun: 0,
        terrainCommands: terrain.commands.length,
        blocksPlaced: 0,
        executed: [],
        error: `Plan needs ${jobs.length} commands, above the limit of ${maxCommands}`,
        durationMs: Date.now() - started,
        warnings,
      };
    }

    const executed: CompiledCommand[] = [];
    let commandsRun = 0;
    let blocksPlaced = 0;
    let currentPhase: Phase = 'foundation';
    const footprint = planFootprint(options.compiled);
    const guard = new GameruleGuard({
      runner: this.options.runner,
      ...(this.options.gameruleStatePath ? { statePath: this.options.gameruleStatePath } : {}),
      ...(this.logger ? { logger: this.logger } : {}),
    });
    let forceloaded = false;
    let failed: Job | undefined;
    let error: string | undefined;
    let aborted = false;

    try {
      if (options.forceload) {
        for (const command of forceloadCommands(footprint, 'add')) {
          const result = await this.options.runner.run(command, { timeoutMs: 5_000 });
          if (result.ok) forceloaded = true;
          else warnings.push('Could not forceload the build area; chunks may unload.');
        }
      }
      const guarded = await guard.engage().catch((guardError) => {
        warnings.push(`Could not suppress command feedback: ${String(guardError)}`);
        return false;
      });
      if (!guarded) warnings.push('Gamerule guard unavailable; command feedback may be noisy.');

      for (let index = 0; index < jobs.length; index++) {
        const job = jobs[index] as Job;
        if (options.signal?.aborted) {
          aborted = true;
          break;
        }
        if (Date.now() - started > maxTimeMs) {
          error = `Build exceeded the ${Math.round(maxTimeMs / 1000)}s time limit`;
          break;
        }
        if (job.phase !== currentPhase) {
          currentPhase = job.phase;
          options.onPhase?.(job.phase, index, jobs.length);
        }
        await this.limiter.wait(options.signal);
        let result = await this.options.runner.run(job.command, {
          timeoutMs: 15_000,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (!result.ok && UNLOADED_PATTERN.test(describeResult(result))) {
          await new Promise((resolve) => setTimeout(resolve, 750));
          result = await this.options.runner.run(job.command, {
            timeoutMs: 20_000,
            ...(options.signal ? { signal: options.signal } : {}),
          });
        }
        commandsRun++;
        if (!result.ok) {
          failed = job;
          error = describeResult(result);
          break;
        }
        if (job.compiled) {
          executed.push(job.compiled);
          blocksPlaced += job.compiled.volume;
        }
        const progress: BuildProgress = {
          phase: job.phase,
          commandIndex: index + 1,
          totalCommands: jobs.length,
          blocksPlaced,
          totalBlocks: options.compiled.totalBlocks + terrain.commands.length,
        };
        options.onProgress?.(progress);
      }
    } catch (caught) {
      if (options.signal?.aborted) aborted = true;
      else error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      await guard.restore().catch((guardError) => {
        warnings.push(`Failed to restore gamerules: ${String(guardError)}`);
      });
      if (forceloaded) {
        for (const command of forceloadCommands(footprint, 'remove')) {
          await this.options.runner.run(command, { timeoutMs: 5_000 }).catch(() => undefined);
        }
      }
    }

    let verification: VerificationResult | undefined;
    if (!error && !aborted && this.options.world && (options.verifySamples ?? 0) > 0) {
      const samples = sampleCompiled(options.compiled.commands, options.verifySamples ?? 24);
      verification = await verifySamples(this.options.world, samples);
      if (!verification.ok) {
        warnings.push(
          `Verification found ${verification.mismatches.length}/${verification.sampled} mismatched samples; retrying affected boxes.`,
        );
        const retry = options.compiled.commands.filter((command) =>
          verification!.mismatches.some((mismatch) =>
            mismatch.position.every(
              (value, axis) => value >= command.from[axis]! && value <= command.to[axis]!,
            ),
          ),
        );
        for (const command of retry.slice(0, 40)) {
          if (options.signal?.aborted) break;
          await this.limiter.wait(options.signal);
          await this.options.runner
            .run(command.command, {
              timeoutMs: 15_000,
              ...(options.signal ? { signal: options.signal } : {}),
            })
            .catch(() => undefined);
        }
        verification = await verifySamples(this.options.world, samples);
        if (!verification.ok) {
          warnings.push(
            `Verification still shows ${verification.mismatches.length} mismatch(es); the server may have rejected some blocks.`,
          );
        }
      }
    }

    return {
      ok: !error && !aborted,
      aborted,
      commandsTotal: jobs.length,
      commandsRun,
      terrainCommands: terrain.commands.length,
      blocksPlaced,
      executed,
      ...(failed?.compiled ? { failedCommand: failed.compiled } : {}),
      ...(error ? { error } : {}),
      durationMs: Date.now() - started,
      ...(verification ? { verification } : {}),
      warnings,
    };
  }
}
