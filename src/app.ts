import { resolve } from 'node:path';
import { BlockRegistry } from './dsl/block.js';
import type { BlockSmithConfig } from './config/schema.js';
import { buildLlmChain } from './llm/index.js';
import type { LlmChain } from './llm/chain.js';
import { Architect } from './agents/architect.js';
import { Critic } from './agents/critic.js';
import { Quartermaster } from './agents/quartermaster.js';
import { IntentRouter } from './agents/router.js';
import { MineflayerGateway } from './connection/gateway.js';
import { BuildExecutor } from './executor/executor.js';
import { UndoManager } from './executor/undo.js';
import { recoverGamerules } from './executor/gamerules.js';
import { Allowlist } from './safety/allowlist.js';
import { AuditLogger } from './safety/audit.js';
import { QuotaTracker } from './safety/quotas.js';
import { RegionStore } from './safety/regions.js';
import { Orchestrator } from './orchestrator/orchestrator.js';
import { errorMessage } from './util/errors.js';
import { createLogger, type Logger } from './util/logger.js';
import { storageDir } from './util/paths.js';
import type { Gateway } from './connection/types.js';

export interface BlockSmithRuntime {
  config: BlockSmithConfig;
  logger: Logger;
  registry: BlockRegistry;
  chain: LlmChain;
  gateway: Gateway;
  orchestrator: Orchestrator;
  regions: RegionStore;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface CreateRuntimeOptions {
  config: BlockSmithConfig;
  logger?: Logger;
  gateway?: Gateway;
  chain?: LlmChain;
}

/**
 * Wires the configured components together. The gateway is injectable so tests
 * and dry-run tools can substitute a fake server.
 */
export function createRuntime(options: CreateRuntimeOptions): BlockSmithRuntime {
  const { config } = options;
  const logger =
    options.logger ??
    createLogger({
      level: config.logging.level,
      pretty: config.logging.pretty,
    });
  const registry = new BlockRegistry(config.minecraft.version);
  const chain = options.chain ?? buildLlmChain(config.llm);
  const gateway =
    options.gateway ?? new MineflayerGateway({ connection: config.connection, logger });

  const architect = new Architect({
    chain: chain.size > 0 ? chain : undefined,
    registry,
    maxSize: config.build.maxSize,
    maxBlocks: config.build.maxBlocks,
    allowFluids: config.build.allowFluids,
    repairLoops: config.build.repairLoops,
    fallbackToTemplates: config.llm.fallbackToTemplates,
    logger,
  });
  const critic = new Critic({
    registry,
    chain: chain.size > 0 ? chain : undefined,
    logger,
  });
  const quartermaster = new Quartermaster({
    registry,
    chain: chain.size > 0 ? chain : undefined,
    version: config.minecraft.version,
    logger,
  });
  const router = new IntentRouter({ chain: chain.size > 0 ? chain : undefined, logger });

  const storageRoot = storageDir(config.storage.dir);
  const undo = new UndoManager({
    root: storageRoot,
    depth: config.storage.undoDepth,
    logger,
  });
  const executor = new BuildExecutor({
    runner: gateway,
    world: gateway,
    logger,
    commandsPerSecond: config.build.commandsPerSecond,
    fillLimit: config.build.fillLimit,
    maxCommandsPerBuild: config.build.maxCommandsPerBuild,
    maxBuildTimeMs: config.build.maxBuildTimeMs,
    gameruleStatePath: resolve(storageRoot, 'gamerules.json'),
  });
  const regions = new RegionStore(resolve(config.safety.protectedRegionsFile));
  const quotas = new QuotaTracker(config.safety.quotaBlocksPerHour);
  const allowlist = new Allowlist(config.chat.allowlist);
  const audit = new AuditLogger(resolve(config.safety.auditLogFile), logger);

  const orchestrator = new Orchestrator({
    config,
    gateway,
    registry,
    architect,
    quartermaster,
    critic,
    executor,
    undo,
    regions,
    quotas,
    allowlist,
    audit,
    router,
    logger,
  });

  let started = false;

  return {
    config,
    logger,
    registry,
    chain,
    gateway,
    orchestrator,
    regions,
    async start() {
      if (started) return;
      await regions.load();
      await gateway.start();
      started = true;
      await recoverGamerules(gateway, resolve(storageRoot, 'gamerules.json'), logger).catch(
        (error) => {
          logger.warn({ err: errorMessage(error) }, 'Could not recover gamerules');
        },
      );
      const op = await gateway.probeOp();
      if (op === false) {
        logger.warn(
          `The bot is not an operator. Grant it with: /op ${config.connection.username} (or enable cheats in a LAN world).`,
        );
      } else if (op === null) {
        logger.warn(
          'Could not determine whether the bot is OP. Building needs operator permissions or cheats.',
        );
      } else {
        logger.info('Operator permissions confirmed');
      }
    },
    async stop() {
      await gateway.stop();
    },
  };
}
