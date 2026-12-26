import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BlockRegistry } from '../../src/dsl/block.js';
import { BuildPlanSchema, type BuildPlan } from '../../src/dsl/schema.js';
import { validatePlan } from '../../src/dsl/validate.js';
import { loadConfig, type DeepPartial } from '../../src/config/index.js';
import type { BlockSmithConfig } from '../../src/config/schema.js';
import { MineflayerGateway } from '../../src/connection/gateway.js';
import { compilePlan, type CompiledPlan } from '../../src/executor/compiler.js';
import { BuildExecutor } from '../../src/executor/executor.js';
import { UndoManager } from '../../src/executor/undo.js';
import { statesMatch } from '../../src/executor/verify.js';
import {
  buildChargePlan,
  chargesForCommands,
  chargesForVoxels,
  parseClearResponse,
  refundCommands,
  splitChargeCount,
  ChargeLedger,
} from '../../src/materials/charge.js';
import { scanInventory, type InventoryScan } from '../../src/materials/inventory.js';
import { computeMaterialReport } from '../../src/materials/report.js';
import { createLogger } from '../../src/util/logger.js';
import { errorMessage } from '../../src/util/errors.js';
import type { VoxelMap } from '../../src/voxel/types.js';
import type { Vec3 } from '../../src/util/vec.js';

/** A small hut that exercises fills, a door and an attached block. */
const TEST_PLAN: BuildPlan = BuildPlanSchema.parse({
  version: 1,
  meta: {
    name: 'Integration Hut',
    style: 'test',
    notes: 'Built and restored by test/integration/run.ts.',
  },
  size: [5, 5, 5],
  terrain: { mode: 'none' },
  palette: {
    foundation: 'minecraft:stone_bricks',
    wall: 'minecraft:stone_bricks',
    floor: 'minecraft:oak_planks',
    roof: 'minecraft:oak_planks',
    door: 'minecraft:oak_door',
    light: 'minecraft:torch',
  },
  components: [
    {
      id: 'foundation',
      phase: 'foundation',
      ops: [{ op: 'fill', block: '$foundation', from: [0, 0, 0], to: [4, 0, 4] }],
    },
    {
      id: 'floor',
      phase: 'foundation',
      ops: [{ op: 'fill', block: '$floor', from: [1, 1, 1], to: [3, 1, 3] }],
    },
    {
      id: 'walls',
      phase: 'solid',
      ops: [{ op: 'box', block: '$wall', from: [0, 1, 0], to: [4, 3, 4], hollow: true }],
    },
    {
      id: 'roof',
      phase: 'solid',
      ops: [{ op: 'fill', block: '$roof', from: [0, 4, 0], to: [4, 4, 4] }],
    },
    {
      id: 'door',
      phase: 'attached',
      ops: [{ op: 'door', block: '$door', at: [2, 1, 4], facing: 'south' }],
    },
    {
      id: 'torch',
      phase: 'attached',
      ops: [{ op: 'set', block: '$light', at: [2, 2, 1] }],
    },
  ],
});

const USAGE = `BlockSmith integration test

Builds a small hut on a live server, verifies the placed blocks and restores
the original area afterwards. The bot must be an operator.

Usage:
  pnpm integration [options]

Options:
  -c, --config <path>     YAML config (default: config/default.yaml)
      --host <host>       Server host (env: BLOCKSMITH_TEST_HOST)
      --port <port>       Server port (env: BLOCKSMITH_TEST_PORT)
      --username <name>   Bot username (env: BLOCKSMITH_TEST_USERNAME)
      --auth <mode>       offline | microsoft (env: BLOCKSMITH_TEST_AUTH)
      --version <value>   Protocol version or "auto"
      --survival          Also test inventory seeding, charging, build and refund
      --keep              Leave the hut in place (skips undo)
      --no-color          Disable ANSI colours
  -h, --help              Show this message

Example:
  docker compose up -d
  pnpm integration
`;

interface IntegrationOptions {
  config?: string;
  host?: string;
  port?: number;
  username?: string;
  auth?: 'offline' | 'microsoft';
  version?: string;
  survival: boolean;
  keep: boolean;
  help: boolean;
}

function parseIntegrationArgs(argv: string[]): IntegrationOptions {
  const { values } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: {
      config: { type: 'string', short: 'c' },
      host: { type: 'string' },
      port: { type: 'string' },
      username: { type: 'string' },
      auth: { type: 'string' },
      version: { type: 'string' },
      survival: { type: 'boolean', default: false },
      keep: { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`--port must be an integer from 1 to 65535, got "${values.port}"`);
    }
  }
  if (values.auth !== undefined && values.auth !== 'offline' && values.auth !== 'microsoft') {
    throw new Error('--auth must be offline or microsoft');
  }
  return {
    ...(values.config ? { config: values.config } : {}),
    ...(values.host ? { host: values.host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(values.username ? { username: values.username } : {}),
    ...(values.auth ? { auth: values.auth as 'offline' | 'microsoft' } : {}),
    ...(values.version ? { version: values.version } : {}),
    survival: values.survival,
    keep: values.keep,
    help: values.help,
  };
}

function overridesFor(options: IntegrationOptions): DeepPartial<BlockSmithConfig> {
  const connection: Record<string, unknown> = {};
  const host = options.host ?? process.env.BLOCKSMITH_TEST_HOST;
  const port = options.port ?? numberFromEnv(process.env.BLOCKSMITH_TEST_PORT);
  const username = options.username ?? process.env.BLOCKSMITH_TEST_USERNAME;
  const auth = options.auth ?? envAuth(process.env.BLOCKSMITH_TEST_AUTH);
  if (host) connection.host = host;
  if (port !== undefined) connection.port = port;
  if (username) connection.username = username;
  if (auth) connection.auth = auth;
  if (options.version) connection.version = options.version;
  // Never reconnect during a one-shot test: a dropped connection should fail fast.
  connection.reconnect = false;
  return { connection } as DeepPartial<BlockSmithConfig>;
}

function numberFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function envAuth(value: string | undefined): 'offline' | 'microsoft' | undefined {
  return value === 'offline' || value === 'microsoft' ? value : undefined;
}

function colour(enabled: boolean, code: number, text: string): string {
  return enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function pass(enabled: boolean, message: string): void {
  console.log(`${colour(enabled, 32, 'PASS')} ${message}`);
}

function fail(enabled: boolean, message: string): void {
  console.error(`${colour(enabled, 31, 'FAIL')} ${message}`);
}

function info(enabled: boolean, message: string): void {
  console.log(`${colour(enabled, 36, 'INFO')} ${message}`);
}

async function restoreArea(
  undo: UndoManager,
  player: string,
  gateway: MineflayerGateway,
  keep: boolean,
): Promise<boolean> {
  if (keep) return true;
  const result = await undo.undo(player, gateway, { fillLimit: 32_768 });
  if (!result) throw new Error('No undo snapshot was found after the build');
  for (const command of result.commands) {
    const execution = await gateway.run(command, { timeoutMs: 15_000 });
    if (!execution.ok) {
      throw new Error(`Undo command failed: ${execution.error ?? command}`);
    }
  }
  const restored = UndoManager.expand(result.snapshot);
  const keys = [...restored.keys()].sort();
  const step = Math.max(1, Math.floor(keys.length / 12));
  let mismatches = 0;
  for (let index = 0; index < keys.length; index += step) {
    const key = keys[index]!;
    const [x, y, z] = key.split(',').map(Number) as Vec3;
    const expected = restored.get(key)!.state;
    const actual = await gateway.blockAt([x, y, z]);
    if (!statesMatch(actual, expected)) mismatches++;
  }
  if (mismatches > 0) {
    throw new Error(
      `${mismatches} sampled block(s) did not match the pre-build snapshot after undo`,
    );
  }
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mustRun(gateway: MineflayerGateway, command: string): Promise<void> {
  const result = await gateway.run(command, { timeoutMs: 8_000, silentTimeoutMs: 3_000 });
  if (!result.ok) {
    throw new Error(`Command "${command}" failed: ${result.error ?? result.raw.join(' | ')}`);
  }
}

async function inventoryOrThrow(
  gateway: MineflayerGateway,
  player: string,
  options: Parameters<typeof scanInventory>[2],
): Promise<InventoryScan> {
  const scan = await scanInventory(gateway, player, options);
  if (!scan.ok) throw new Error(`Inventory scan failed: ${scan.error ?? 'unknown error'}`);
  return scan;
}

function assertCount(actual: number, expected: number, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function seedItems(
  gateway: MineflayerGateway,
  player: string,
  required: Record<string, number>,
): Promise<void> {
  for (const [item, count] of Object.entries(required).sort(([a], [b]) => a.localeCompare(b))) {
    for (const chunk of splitChargeCount(count, 64)) {
      await mustRun(gateway, `give ${player} ${item} ${chunk}`);
    }
  }
  await sleep(400);
}

async function chargeExact(
  gateway: MineflayerGateway,
  player: string,
  plan: ReturnType<typeof buildChargePlan>,
): Promise<ChargeLedger> {
  const ledger = new ChargeLedger({ player });
  for (const entry of plan.items) {
    let removed = 0;
    for (const chunk of splitChargeCount(entry.count, 64)) {
      const result = await gateway.run(`clear ${player} ${entry.item} ${chunk}`, {
        timeoutMs: 8_000,
        silentTimeoutMs: 3_000,
      });
      const parsed = parseClearResponse(result.raw.join('\n'));
      if (!result.ok || parsed.removed < chunk) {
        throw new Error(
          `Charge failed for ${entry.item}: needed ${chunk}, removed ${parsed.removed} (${result.error ?? result.raw.join(' | ')})`,
        );
      }
      removed += parsed.removed;
    }
    ledger.recordCharge(entry.item, removed);
  }
  return ledger;
}

interface SurvivalScenarioOptions {
  gateway: MineflayerGateway;
  executor: BuildExecutor;
  undo: UndoManager;
  player: string;
  config: BlockSmithConfig;
  voxels: VoxelMap;
  compiled: CompiledPlan;
  origin: Vec3;
  useColour: boolean;
}

/**
 * Exercises the survival path against a real server: /give seeding, exact
 * /clear charging, a verified build, then a deliberately aborted build whose
 * unplaced materials are refunded. Inventory deltas are asserted at each step.
 */
async function survivalScenario(options: SurvivalScenarioOptions): Promise<void> {
  const { gateway, executor, undo, player, config, voxels, compiled, origin, useColour } = options;
  const scanOptions = {
    includeArmor: config.survival.includeArmor,
    includeOffhand: config.survival.includeOffhand,
    includeShulkerContents: config.survival.includeChests,
  };
  const required = chargesForVoxels(voxels);
  const requiredCount = Object.values(required).reduce((sum, count) => sum + count, 0);
  const max: Vec3 = [
    origin[0] + compiled.rotatedSize[0] - 1,
    origin[1] + compiled.rotatedSize[1] - 1,
    origin[2] + compiled.rotatedSize[2] - 1,
  ];

  info(useColour, `Survival scenario: seeding ${requiredCount} required items...`);
  try {
    await mustRun(gateway, 'gamemode survival');
    await sleep(400);
    const mode = await gateway.getPlayer(player);
    if (mode?.gamemode !== 'survival') {
      throw new Error(
        `Could not switch the bot to survival mode (reported: ${mode?.gamemode ?? 'unknown'})`,
      );
    }

    await seedItems(gateway, player, required);
    const seeded = await inventoryOrThrow(gateway, player, scanOptions);
    for (const [item, count] of Object.entries(required)) {
      if ((seeded.items[item] ?? 0) < count) {
        throw new Error(
          `/give did not seed ${item}: expected at least ${count}, got ${seeded.items[item] ?? 0}`,
        );
      }
    }
    const report = computeMaterialReport(voxels, seeded.items);
    if (Object.keys(report.shortages).length > 0 || report.coverage < 0.9999) {
      throw new Error('The material report still shows shortages after seeding the full BOM');
    }

    const chargePlan = buildChargePlan(required, seeded.items);
    const ledger = await chargeExact(gateway, player, chargePlan);
    await sleep(300);
    const charged = await inventoryOrThrow(gateway, player, scanOptions);
    for (const entry of chargePlan.items) {
      assertCount(
        charged.items[entry.item] ?? 0,
        (seeded.items[entry.item] ?? 0) - entry.count,
        `Inventory delta after charging ${entry.item}`,
      );
    }
    for (const [item, count] of Object.entries(required)) {
      assertCount(ledger.chargedItems[item] ?? 0, count, `Charge ledger for ${item}`);
    }
    pass(
      useColour,
      `Charged the exact BOM (${chargePlan.totalItems} items); inventory deltas matched`,
    );

    const snapshot = await undo.capture(player, origin, max, gateway);
    await undo.push(snapshot);
    const result = await executor.execute({
      player,
      plan: TEST_PLAN,
      compiled,
      voxels,
      verifySamples: 24,
      forceload: false,
    });
    if (!result.ok || !result.verification?.ok) {
      throw new Error(
        `Survival build failed: ${result.error ?? result.verification?.mismatches.length + ' mismatched samples'}`,
      );
    }
    await restoreArea(undo, player, gateway, false);
    pass(useColour, 'Survival build verified and undone');

    info(useColour, 'Survival scenario: forcing an aborted build to verify refunds...');
    await seedItems(gateway, player, required);
    const beforeCharge = await inventoryOrThrow(gateway, player, scanOptions);
    const refundLedger = await chargeExact(
      gateway,
      player,
      buildChargePlan(required, beforeCharge.items),
    );
    const partialSnapshot = await undo.capture(player, origin, max, gateway);
    await undo.push(partialSnapshot);
    const abort = new AbortController();
    const partial = await executor.execute({
      player,
      plan: TEST_PLAN,
      compiled,
      voxels,
      verifySamples: 0,
      forceload: false,
      signal: abort.signal,
      onProgress: (progress) => {
        if (progress.commandIndex >= 3) abort.abort();
      },
    });
    if (partial.ok || !partial.aborted || partial.commandsRun === 0) {
      throw new Error('The refund test expected a build that was aborted after a few commands');
    }
    const placed = chargesForCommands(partial.executed);
    for (const [item, count] of Object.entries(placed)) {
      refundLedger.recordPlacement(item, count);
    }
    const refunds = refundLedger.refundable();
    if (Object.keys(refunds).length === 0) {
      throw new Error('The aborted build produced no refundable materials');
    }
    for (const command of refundCommands(player, refunds)) {
      await mustRun(gateway, command);
    }
    await sleep(300);
    const afterRefund = await inventoryOrThrow(gateway, player, scanOptions);
    for (const item of Object.keys(required)) {
      assertCount(
        afterRefund.items[item] ?? 0,
        (beforeCharge.items[item] ?? 0) - (placed[item] ?? 0),
        `Inventory after refund for ${item}`,
      );
    }
    await restoreArea(undo, player, gateway, false);
    const refundCount = Object.values(refunds).reduce((sum, count) => sum + count, 0);
    pass(
      useColour,
      `Aborted build refunded ${refundCount} unplaced items; inventory deltas matched`,
    );
  } finally {
    await gateway.run('gamemode creative', { timeoutMs: 5_000 }).catch(() => undefined);
  }
}

async function main(): Promise<number> {
  let options: IntegrationOptions;
  try {
    options = parseIntegrationArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${errorMessage(error)}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const useColour = !process.env.NO_COLOR && !process.argv.includes('--no-color');
  const configPath = options.config ?? process.env.BLOCKSMITH_CONFIG ?? 'config/default.yaml';
  let config: BlockSmithConfig;
  try {
    config = await loadConfig({ configPath, overrides: overridesFor(options) });
  } catch (error) {
    fail(useColour, `Could not load configuration: ${errorMessage(error)}`);
    return 2;
  }

  const registry = new BlockRegistry(config.minecraft.version);
  const validation = validatePlan(TEST_PLAN, {
    version: config.minecraft.version,
    registry,
    maxSize: config.build.maxSize,
    maxBlocks: config.build.maxBlocks,
    allowFluids: config.build.allowFluids,
  });
  if (!validation.ok || !validation.voxels) {
    fail(
      useColour,
      `Test plan is invalid: ${validation.errors.map((entry) => entry.message).join('; ')}`,
    );
    return 1;
  }
  const voxels = validation.voxels;
  const logger = createLogger({ level: 'warn', pretty: false, silent: true });
  const gateway = new MineflayerGateway({ connection: config.connection, logger });
  const storageRoot = await mkdtemp(join(tmpdir(), 'blocksmith-integration-'));
  const undo = new UndoManager({ root: storageRoot, depth: 1, logger });
  let captured = false;
  const keep = options.keep;
  let status = 0;

  try {
    info(
      useColour,
      `Connecting to ${config.connection.host}:${config.connection.port} as ${config.connection.username}...`,
    );
    await gateway.start();
    const player = await gateway.getPlayer(config.connection.username);
    if (!player) throw new Error('Connected but the bot is not visible on the server');
    const op = await gateway.probeOp();
    if (op !== true) {
      fail(
        useColour,
        `The bot is not an operator. Run "/op ${config.connection.username}" or enable cheats.`,
      );
      return 2;
    }
    info(useColour, `Operator confirmed at ${player.position.join(' ')} (${player.gamemode})`);

    const setup = await gateway.run('gamemode creative', { timeoutMs: 5_000 });
    if (!setup.ok) {
      throw new Error(`Could not switch to creative mode: ${setup.error ?? setup.raw.join(' | ')}`);
    }

    const origin: Vec3 = [player.position[0] + 8, player.position[1] + 6, player.position[2] + 8];
    const max: Vec3 = [
      origin[0] + TEST_PLAN.size[0] - 1,
      origin[1] + TEST_PLAN.size[1] - 1,
      origin[2] + TEST_PLAN.size[2] - 1,
    ];
    info(useColour, `Build origin ${origin.join(' ')} (${TEST_PLAN.size.join('x')})`);

    const snapshot = await undo.capture(config.connection.username, origin, max, gateway);
    captured = true;
    await undo.push(snapshot);
    info(useColour, `Captured ${snapshot.rows.length} undo row(s); building...`);

    const compiled = compilePlan(TEST_PLAN, voxels, {
      origin,
      rotation: 0,
      fillLimit: config.build.fillLimit,
    });
    const executor = new BuildExecutor({
      runner: gateway,
      world: gateway,
      logger,
      commandsPerSecond: Math.max(10, config.build.commandsPerSecond),
      fillLimit: config.build.fillLimit,
      maxCommandsPerBuild: config.build.maxCommandsPerBuild,
      maxBuildTimeMs: config.build.maxBuildTimeMs,
    });
    const result = await executor.execute({
      player: config.connection.username,
      plan: TEST_PLAN,
      compiled,
      voxels,
      verifySamples: 24,
      forceload: false,
    });
    if (!result.ok) {
      throw new Error(
        `Build failed after ${result.commandsRun}/${result.commandsTotal} commands: ${result.error ?? 'unknown error'}`,
      );
    }
    if (!result.verification) throw new Error('The build produced no verification result');
    if (!result.verification.ok) {
      const mismatches = result.verification.mismatches
        .slice(0, 3)
        .map(
          (mismatch) =>
            `${mismatch.position.join(' ')} expected ${mismatch.expected}, found ${mismatch.actual ?? 'unloaded'}`,
        )
        .join('; ');
      throw new Error(
        `Verification failed: ${result.verification.mismatches.length}/${result.verification.sampled} sampled blocks mismatched (${mismatches})`,
      );
    }
    pass(
      useColour,
      `Built ${result.blocksPlaced} blocks in ${result.commandsRun} commands; ` +
        `${result.verification.matched}/${result.verification.sampled} samples verified`,
    );

    info(useColour, 'Restoring the original area...');
    await restoreArea(undo, config.connection.username, gateway, keep);
    pass(useColour, keep ? 'Undo skipped (--keep)' : 'Undo restored the original blocks');

    if (options.survival) {
      await survivalScenario({
        gateway,
        executor,
        undo,
        player: config.connection.username,
        config,
        voxels,
        compiled,
        origin,
        useColour,
      });
    }
  } catch (error) {
    status = 1;
    fail(useColour, errorMessage(error));
    if (captured && !keep) {
      try {
        await restoreArea(undo, config.connection.username, gateway, false);
        info(useColour, 'Restored the area after the failure');
      } catch (restoreError) {
        fail(useColour, `Could not restore the test area: ${errorMessage(restoreError)}`);
      }
    }
  } finally {
    await gateway.stop().catch(() => undefined);
    await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  return status;
}

const status = await main();
process.exitCode = status;
if (status !== 0) process.exit(status);
