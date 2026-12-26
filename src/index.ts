#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BuildPlanSchema, type BuildPlan } from './dsl/schema.js';
import { BlockRegistry } from './dsl/block.js';
import type { Rotation } from './dsl/constants.js';
import { loadConfig, ConfigError, type DeepPartial } from './config/index.js';
import type { BlockSmithConfig } from './config/schema.js';
import { createRuntime } from './app.js';
import { compatibilityCommand, prepareConnection } from './compat.js';
import { buildLlmChain } from './llm/index.js';
import { Architect } from './agents/architect.js';
import { dryRunPlan } from './executor/dryrun.js';
import { scanInventory } from './materials/inventory.js';
import { formatStacks } from './materials/report.js';
import { itemName } from './materials/sourcing.js';
import { createLogger } from './util/logger.js';
import { writeTextFile } from './util/paths.js';
import { errorMessage } from './util/errors.js';
import type { Vec3 } from './util/vec.js';

const USAGE = `BlockSmith - chat-driven Minecraft build agent

Usage:
  blocksmith [options]                     Connect and run the build bot
  blocksmith setup                         Configure a private local profile
  blocksmith doctor [options]              Check the server port and model providers
  blocksmith compat [list|detect|updates|install|account]  Manage Java compatibility
  blocksmith dry-run <plan.json> [options] Compile a plan to a command script
  blocksmith model [options]               Show the LLM provider chain
  blocksmith inventory <player> [options]  Connect and print a player's inventory
  blocksmith info <player> [options]       Connect and print position/facing/gamemode
  blocksmith --help                        Show this message

Commands:
  dry-run     Validate, voxelize and compile a BuildPlan JSON file without
              connecting. Terrain commands are included by default.
  model       Probe each configured provider and report availability.
  inventory   Read a player's inventory through /data get and print item counts.
  info        Print a player's gamemode, position and facing.

Options:
  -c, --config <path>        YAML config (default: config/default.yaml)
      --host <host>          Server host
      --port <port>          Server port
      --username <name>      Bot username
      --auth <mode>          offline | microsoft
      --version <version>    Minecraft protocol version, or "auto"
      --prefix <text>        Chat command prefix
      --log-level <level>    trace | debug | info | warn | error
      --no-pretty            Disable pretty logs
      --json                 Machine-readable output where supported

Dry-run options:
      --out <file>           Write the script to a file instead of stdout
      --origin <x,y,z>       Build origin (default: 0,64,0)
      --rotate <degrees>     0 | 90 | 180 | 270 (default: 0)
      --prompt <text>        Design with the configured LLM instead of a file
      --max-size <x,y,z>     Cap a generated design (default: build.maxSize)
      --no-terrain           Omit terrain preparation from the script

Environment:
  BLOCKSMITH_CONFIG          Config file path (same as --config)

Examples:
  pnpm dev -- --help
  pnpm dev -- --host localhost --port 25565 --username BlockSmith
  pnpm dev -- dry-run data/examples/cottage.json --out build.txt --origin 100,70,-40
  pnpm dev -- dry-run --prompt "a small medieval watchtower" --out tower.txt
  pnpm dev -- model
  pnpm dev -- inventory Steve
`;

interface CliOptions {
  command: string | undefined;
  positionals: string[];
  config?: string;
  host?: string;
  port?: number;
  username?: string;
  auth?: 'offline' | 'microsoft';
  version?: string;
  prefix?: string;
  logLevel?: string;
  pretty: boolean;
  json: boolean;
  help: boolean;
  out?: string;
  origin?: Vec3;
  rotate?: Rotation;
  prompt?: string;
  maxSize?: Vec3;
  terrain: boolean;
}

function parseNumber(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be a number, got "${value}"`);
  return parsed;
}

function parseVec3(value: string, label: string): Vec3 {
  const parts = value.split(',').map((part) => Number(part.trim()));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    throw new Error(`${label} must be three comma-separated numbers, e.g. 0,64,0`);
  }
  return [parts[0]!, parts[1]!, parts[2]!];
}

function takeValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: undefined,
    positionals: [],
    pretty: true,
    json: false,
    help: false,
    terrain: true,
  };
  const commands = new Set(['compat', 'setup', 'doctor', 'dry-run', 'model', 'inventory', 'info']);
  // pnpm forwards the script separator, while npm consumes it.
  let index = argv[0] === '--' ? 1 : 0;
  while (index < argv.length) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      index++;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      index++;
      continue;
    }
    if (arg === '--no-pretty') {
      options.pretty = false;
      index++;
      continue;
    }
    if (arg === '--no-terrain') {
      options.terrain = false;
      index++;
      continue;
    }
    if (arg === '-c' || arg.startsWith('--')) {
      const [name, inline] = arg.split('=', 2);
      const flag = name!;
      const read = (): string => {
        if (inline !== undefined) return inline;
        const value = takeValue(argv, index, flag);
        index++;
        return value;
      };
      switch (flag) {
        case '-c':
        case '--config':
          options.config = read();
          break;
        case '--host':
          options.host = read();
          break;
        case '--port':
          options.port = parseNumber(read(), '--port');
          break;
        case '--username':
          options.username = read();
          break;
        case '--auth': {
          const auth = read();
          if (auth !== 'offline' && auth !== 'microsoft') {
            throw new Error('--auth must be offline or microsoft');
          }
          options.auth = auth;
          break;
        }
        case '--version':
          options.version = read();
          break;
        case '--prefix':
          options.prefix = read();
          break;
        case '--log-level':
          options.logLevel = read();
          break;
        case '--out':
          options.out = read();
          break;
        case '--origin':
          options.origin = parseVec3(read(), '--origin');
          break;
        case '--rotate': {
          const value = Number(read());
          if (![0, 90, 180, 270].includes(value)) {
            throw new Error('--rotate must be 0, 90, 180 or 270');
          }
          options.rotate = value as Rotation;
          break;
        }
        case '--prompt':
          options.prompt = read();
          break;
        case '--max-size':
          options.maxSize = parseVec3(read(), '--max-size');
          break;
        default:
          throw new Error(`Unknown option ${flag}`);
      }
      index++;
      continue;
    }
    if (!options.command && commands.has(arg)) {
      options.command = arg;
      index++;
      continue;
    }
    options.positionals.push(arg);
    index++;
  }
  return options;
}

function configOverrides(options: CliOptions): DeepPartial<BlockSmithConfig> {
  const overrides: Record<string, unknown> = {};
  const connection: Record<string, unknown> = {};
  if (options.host) connection.host = options.host;
  if (options.port !== undefined) connection.port = options.port;
  if (options.username) connection.username = options.username;
  if (options.auth) connection.auth = options.auth;
  if (options.version) connection.version = options.version;
  if (Object.keys(connection).length > 0) overrides.connection = connection;
  if (options.prefix) overrides.chat = { prefix: options.prefix };
  const logging: Record<string, unknown> = {};
  if (options.logLevel) logging.level = options.logLevel;
  if (!options.pretty) logging.pretty = false;
  if (Object.keys(logging).length > 0) overrides.logging = logging;
  return overrides as DeepPartial<BlockSmithConfig>;
}

async function loadPlanFile(path: string): Promise<BuildPlan> {
  const text = await readFile(resolve(path), 'utf8');
  const json = JSON.parse(text) as unknown;
  const candidate =
    json && typeof json === 'object' && 'plan' in json ? (json as { plan: unknown }).plan : json;
  return BuildPlanSchema.parse(candidate);
}

async function runDryRun(config: BlockSmithConfig, options: CliOptions): Promise<number> {
  const registry = new BlockRegistry(config.minecraft.version);
  let plan: BuildPlan;
  if (options.prompt) {
    const logger = createLogger({
      level: config.logging.level,
      pretty: config.logging.pretty,
      silent: true,
    });
    const chain = buildLlmChain(config.llm);
    const architect = new Architect({
      chain: chain.size > 0 ? chain : undefined,
      registry,
      maxSize: options.maxSize ?? config.build.maxSize,
      maxBlocks: config.build.maxBlocks,
      allowFluids: config.build.allowFluids,
      repairLoops: config.build.repairLoops,
      fallbackToTemplates: config.llm.fallbackToTemplates,
      logger,
    });
    const result = await architect.generate(options.prompt);
    plan = result.plan;
    if (!options.json) {
      process.stderr.write(
        `Designed "${plan.meta.name}" via ${result.usedFallback ? 'template fallback' : `${result.provider}/${result.model}`} (${plan.size.join('x')})\n`,
      );
    }
  } else {
    const path = options.positionals[0];
    if (!path) throw new Error('dry-run needs a plan JSON file or --prompt');
    plan = await loadPlanFile(path);
  }
  const dry = dryRunPlan(plan, registry, {
    origin: options.origin ?? [0, 64, 0],
    rotation: options.rotate ?? 0,
    fillLimit: config.build.fillLimit,
    maxBlocks: config.build.maxBlocks,
    allowFluids: config.build.allowFluids,
    includeTerrain: options.terrain,
  });
  if (options.out) {
    await writeTextFile(resolve(options.out), `${dry.script}\n`);
    if (!options.json) {
      process.stdout.write(
        `Wrote ${dry.totalCommands} commands to ${resolve(options.out)} (${dry.compiled.totalBlocks} blocks, origin ${dry.compiled.origin.join(' ')}).\n`,
      );
    }
  } else if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          name: plan.meta.name,
          size: dry.compiled.rotatedSize,
          origin: dry.compiled.origin,
          blocks: dry.compiled.totalBlocks,
          commands: dry.totalCommands,
          terrainCommands: dry.terrainCommands.length,
          warnings: dry.warnings,
          script: dry.script,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(`${dry.script}\n`);
  }
  return 0;
}

async function runModel(config: BlockSmithConfig, options: CliOptions): Promise<number> {
  const chain = buildLlmChain(config.llm);
  const results = await chain.refreshAvailability();
  const lines = ['Provider chain:'];
  for (const provider of chain.providers) {
    const status = results.find((entry) => entry.provider === provider.name);
    lines.push(
      `  ${provider.name}/${provider.model} (${provider.capability}) — ${status?.available ? 'available' : 'unavailable'}`,
    );
  }
  const ollamaProvider = chain.providers.find((provider) => provider.name === 'ollama');
  if (results.some((entry) => entry.provider === 'nvidia_nim' && !entry.available)) {
    const nim = config.llm.nvidia_nim;
    lines.push(
      '',
      `Check ${nim.apiKeyEnv}, endpoint connectivity and model ID at ${nim.baseUrl}/models.`,
    );
  }
  if (ollamaProvider && 'listModels' in ollamaProvider) {
    const listed = await (ollamaProvider as { listModels(): Promise<string[]> }).listModels();
    if (listed.length > 0) {
      lines.push('', `Installed Ollama models: ${listed.join(', ')}`);
    } else {
      lines.push(
        '',
        `No Ollama model matched. Pull one with: ollama pull ${config.llm.ollama.model}`,
      );
    }
  }
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          chain: chain.providers.map((provider) => ({
            name: provider.name,
            model: provider.model,
            capability: provider.capability,
            available:
              results.find((entry) => entry.provider === provider.name)?.available ?? false,
          })),
          fallbackToTemplates: config.llm.fallbackToTemplates,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return 0;
}

async function runInventory(player: string, options: CliOptions): Promise<number> {
  const config = await prepareConnection(await loadConfigForCli(options));
  const runtime = createRuntime({ config });
  try {
    await runtime.start();
    const scan = await scanInventory(runtime.gateway, player, {
      includeArmor: config.survival.includeArmor,
      includeOffhand: config.survival.includeOffhand,
      includeShulkerContents: config.survival.includeChests,
    });
    if (!scan.ok) throw new Error(`Inventory scan failed: ${scan.error ?? 'unknown error'}`);
    const entries = Object.entries(scan.items).sort(([a], [b]) => a.localeCompare(b));
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ player, items: scan.items, stacks: scan.stackCount }, null, 2)}\n`,
      );
    } else if (entries.length === 0) {
      process.stdout.write(`${player}'s inventory is empty.\n`);
    } else {
      process.stdout.write(
        `${player}'s inventory (${entries.length} kinds, ${scan.stackCount} stacks):\n${entries
          .map(([item, count]) => `  ${itemName(item)} x${count} (${formatStacks(count)})`)
          .join('\n')}\n`,
      );
    }
    return 0;
  } finally {
    await runtime.stop();
  }
}

async function runInfo(player: string, options: CliOptions): Promise<number> {
  const config = await prepareConnection(await loadConfigForCli(options));
  const runtime = createRuntime({ config });
  try {
    await runtime.start();
    const info = await runtime.gateway.getPlayer(player);
    if (!info) throw new Error(`Player ${player} is not visible to the bot`);
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ ...info, gamemode: info.gamemode }, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${info.name}: ${info.gamemode} at ${info.position.join(' ')} facing ${info.facing} (yaw ${Math.round(info.yaw)}°), ${info.dimension}\n`,
      );
    }
    return 0;
  } finally {
    await runtime.stop();
  }
}

async function loadConfigForCli(options: CliOptions): Promise<BlockSmithConfig> {
  const configPath = options.config ?? process.env.BLOCKSMITH_CONFIG ?? 'config/default.yaml';
  if (configPath === '.blocksmith/local.yaml' && !existsSync(configPath)) {
    throw new Error('No local profile found. Run node setup.mjs to create one.');
  }
  return loadConfig({ configPath, overrides: configOverrides(options) });
}

async function runBot(options: CliOptions): Promise<number> {
  const config = await prepareConnection(await loadConfigForCli(options));
  const runtime = createRuntime({ config });
  const { logger } = runtime;
  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Shutting down');
    await runtime
      .stop()
      .catch((error) => logger.warn({ err: errorMessage(error) }, 'Shutdown error'));
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  try {
    await runtime.start();
  } catch (error) {
    await runtime.stop();
    throw error;
  }
  logger.info(
    `BlockSmith is ready. Try "${config.chat.prefix}help" in chat. Press Ctrl+C to stop.`,
  );
  return 0;
}

async function main(argv: string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    switch (options.command) {
      case 'compat':
        await compatibilityCommand(options.positionals, await loadConfigForCli(options));
        return 0;
      case 'setup': {
        const { setup, localProfile } = await import('./setup.js');
        if (
          options.config ||
          Object.keys(configOverrides(options)).length ||
          options.positionals.length
        )
          throw new Error(
            'Run setup without overrides. The wizard manages .blocksmith/local.yaml.',
          );
        if (await setup()) return await runBot({ ...options, config: localProfile });
        return 0;
      }
      case 'doctor': {
        const { diagnose, localProfile } = await import('./setup.js');
        const config = await loadConfigForCli({
          ...options,
          config: options.config ?? process.env.BLOCKSMITH_CONFIG ?? localProfile,
        });
        return (await diagnose(config)) ? 0 : 1;
      }
      case 'dry-run': {
        const configPath = options.config ?? process.env.BLOCKSMITH_CONFIG ?? 'config/default.yaml';
        const config = await loadConfig({ configPath, overrides: configOverrides(options) });
        return await runDryRun(config, options);
      }
      case 'model': {
        const configPath = options.config ?? process.env.BLOCKSMITH_CONFIG ?? 'config/default.yaml';
        const config = await loadConfig({ configPath, overrides: configOverrides(options) });
        return await runModel(config, options);
      }
      case 'inventory': {
        const player = options.positionals[0];
        if (!player) throw new Error('inventory needs a player name');
        return await runInventory(player, options);
      }
      case 'info': {
        const player = options.positionals[0];
        if (!player) throw new Error('info needs a player name');
        return await runInfo(player, options);
      }
      default:
        return await runBot(options);
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(
        `${error.message}\n${error.issues.map((issue) => `  - ${issue}`).join('\n')}\n`,
      );
      return 2;
    }
    process.stderr.write(`BlockSmith failed: ${errorMessage(error)}\n`);
    if (process.env.BLOCKSMITH_DEBUG) process.stderr.write(`${(error as Error)?.stack ?? ''}\n`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1]?.replace(/\\/g, '/').endsWith('/src/index.ts') ||
  process.argv[1]?.replace(/\\/g, '/').endsWith('/dist/index.js') ||
  process.argv[1]?.replace(/\\/g, '/').endsWith('/blocksmith');

if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exitCode = code;
    // Exit explicitly after one-shot commands; the bot path blocks on signals.
    if (!process.argv.includes('--wait')) {
      const isBot = !['dry-run', 'model', 'inventory', 'info'].some((command) =>
        process.argv.includes(command),
      );
      if (!isBot) process.exit(code);
    }
  });
}
