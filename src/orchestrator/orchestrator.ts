import PQueue from 'p-queue';
import { join } from 'node:path';
import type { BlockSmithConfig } from '../config/schema.js';
import type { BuildPlan } from '../dsl/schema.js';
import type { Rotation } from '../dsl/constants.js';
import type { ComponentVoxels } from '../dsl/voxelize.js';
import { voxelizePlan } from '../dsl/voxelize.js';
import type { BlockRegistry } from '../dsl/block.js';
import type { VoxelMap } from '../voxel/types.js';
import type { CompiledPlan } from '../executor/compiler.js';
import { compilePlan, planFootprint } from '../executor/compiler.js';
import { resolveAnchor, rotationForFacing } from '../executor/anchor.js';
import { previewCommands } from '../executor/preview.js';
import type { BuildExecutor } from '../executor/executor.js';
import { type BuildProgress } from '../executor/executor.js';
import { runCommandBatch } from '../executor/batch.js';
import type { UndoManager } from '../executor/undo.js';
import { type Gateway, type ChatEvent, type PlayerSnapshot } from '../connection/types.js';
import { parseChatLine, type ParsedChat } from '../chat/parser.js';
import { progressBar } from '../chat/tellraw.js';
import type { Architect } from '../agents/architect.js';
import { Architect as ArchitectClass } from '../agents/architect.js';
import type { Critic } from '../agents/critic.js';
import type { Quartermaster } from '../agents/quartermaster.js';
import { type QuartermasterAssessment, type QuartermasterOption } from '../agents/quartermaster.js';
import type { IntentRouter } from '../agents/router.js';
import {
  buildChargePlan,
  chargesForCommands,
  chargesForVoxels,
  parseClearResponse,
  refundCommands,
  splitChargeCount,
  ChargeLedger,
  type ChargePlan,
} from '../materials/charge.js';
import { computeMaterialReport, shortageList } from '../materials/report.js';
import { remapPlan, substitutionMap } from '../materials/substitute.js';
import { scanInventory } from '../materials/inventory.js';
import { subsetVoxels } from '../materials/scale.js';
import { itemName } from '../materials/sourcing.js';
import type { Allowlist } from '../safety/allowlist.js';
import type { QuotaTracker } from '../safety/quotas.js';
import type { RegionStore } from '../safety/regions.js';
import type { AuditLogger } from '../safety/audit.js';
import { sha256, stableStringify } from '../util/hash.js';
import { errorMessage } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import type { Vec3 } from '../util/vec.js';

export type SessionState =
  | 'designing'
  | 'review'
  | 'awaiting_confirm'
  | 'queued'
  | 'building'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface BuildSession {
  player: string;
  state: SessionState;
  request: string;
  createdAt: number;
  updatedAt: number;
  plan?: BuildPlan;
  voxels?: VoxelMap;
  components?: Map<string, ComponentVoxels>;
  compiled?: CompiledPlan;
  assessment?: QuartermasterAssessment;
  chargePlan?: ChargePlan;
  origin: Vec3;
  rotation: Rotation;
  rotationTouched: boolean;
  anchorOverride?: Vec3;
  position?: PlayerSnapshot;
  provider?: string;
  model?: string;
  usedFallback?: boolean;
  warnings: string[];
  abort?: AbortController;
  previewTimer?: NodeJS.Timeout;
  lastProgressAt: number;
  partial?: boolean;
  fullVoxels?: VoxelMap;
  fullComponents?: Map<string, ComponentVoxels>;
}

export interface OrchestratorOptions {
  config: BlockSmithConfig;
  gateway: Gateway;
  registry: BlockRegistry;
  architect: Architect;
  quartermaster: Quartermaster;
  critic?: Critic;
  executor: BuildExecutor;
  undo: UndoManager;
  regions: RegionStore;
  quotas: QuotaTracker;
  allowlist: Allowlist;
  audit: AuditLogger;
  router?: IntentRouter;
  logger?: Logger;
}

const ACTIVE_STATES: SessionState[] = ['designing', 'queued', 'building'];
const CONFIRM_STATES: SessionState[] = ['review', 'awaiting_confirm'];

export class Orchestrator {
  readonly options: OrchestratorOptions;
  private readonly config: BlockSmithConfig;
  private readonly gateway: Gateway;
  private readonly registry: BlockRegistry;
  private readonly architect: Architect;
  private readonly quartermaster: Quartermaster;
  private readonly critic: Critic | undefined;
  private readonly executor: BuildExecutor;
  private readonly undo: UndoManager;
  private readonly regions: RegionStore;
  private readonly quotas: QuotaTracker;
  private readonly allowlist: Allowlist;
  private readonly audit: AuditLogger;
  private readonly router: IntentRouter | undefined;
  private readonly logger: Logger | undefined;
  private readonly sessions = new Map<string, BuildSession>();
  private readonly queue: PQueue;

  constructor(options: OrchestratorOptions) {
    this.options = options;
    this.config = options.config;
    this.gateway = options.gateway;
    this.registry = options.registry;
    this.architect = options.architect;
    this.quartermaster = options.quartermaster;
    this.critic = options.critic;
    this.executor = options.executor;
    this.undo = options.undo;
    this.regions = options.regions;
    this.quotas = options.quotas;
    this.allowlist = options.allowlist;
    this.audit = options.audit;
    this.router = options.router;
    this.logger = options.logger;
    this.queue = new PQueue({ concurrency: 1 });
    this.gateway.onChat((event) => {
      void this.handleChat(event);
    });
    this.gateway.onJoin((info) => {
      if (info.reconnect) this.gateway.chat('BlockSmith is back online.');
    });
  }

  getSession(player: string): BuildSession | undefined {
    return this.sessions.get(player);
  }

  queueSize(): number {
    return this.queue.size + this.queue.pending;
  }

  /** Wait until every queued build has finished (used by tests and shutdown). */
  async idle(): Promise<void> {
    await this.queue.onIdle();
  }

  async handleChat(event: ChatEvent): Promise<void> {
    if (!this.allowlist.allows(event.player)) return;
    if (event.player.toLowerCase() === this.gateway.username.toLowerCase()) return;
    const parsed = parseChatLine(event.message, this.config.chat.prefix, this.gateway.username);
    if (!parsed) return;
    try {
      await this.dispatch(event.player, parsed);
    } catch (error) {
      this.logger?.warn({ err: errorMessage(error), player: event.player }, 'Chat handler failed');
      await this.reply(event.player, `Something went wrong: ${errorMessage(error)}`);
    }
  }

  private async dispatch(player: string, parsed: ParsedChat): Promise<void> {
    switch (parsed.name) {
      case 'help':
        await this.reply(player, this.helpText());
        return;
      case 'build': {
        const request = parsed.rest || parsed.args.join(' ');
        if (!request) {
          await this.reply(
            player,
            'What should I build? Example: !build a medieval watchtower by the river',
          );
          return;
        }
        await this.beginBuild(player, request);
        return;
      }
      case 'edit': {
        const request = parsed.rest || parsed.args.join(' ');
        if (!request) {
          await this.reply(
            player,
            'What should I change? Example: !edit switch the wood to spruce',
          );
          return;
        }
        await this.beginEdit(player, request);
        return;
      }
      case 'confirm':
        await this.confirm(player);
        return;
      case 'cancel':
        await this.cancel(player);
        return;
      case 'undo':
        await this.undoBuild(player);
        return;
      case 'redo':
        await this.redoBuild(player);
        return;
      case 'stop':
        await this.stop(player);
        return;
      case 'materials':
        await this.showMaterials(player);
        return;
      case 'shop':
        await this.showShop(player);
        return;
      case 'recheck':
        await this.recheck(player);
        return;
      case 'model':
        await this.showModel(player);
        return;
      case 'rotate':
        await this.rotate(player, parsed.args);
        return;
      case 'here':
        await this.setAnchorHere(player);
        return;
      case 'at':
        await this.setAnchorAt(player, parsed.args);
        return;
      case 'protect':
        await this.protect(player, parsed.args);
        return;
      case 'unprotect':
        await this.unprotect(player, parsed.args);
        return;
      case 'regions':
        await this.listRegions(player);
        return;
      case 'preview':
        await this.sendPreviewNow(player);
        return;
      case 'option':
        await this.chooseOption(player, parsed.args[0] ?? '');
        return;
      case 'continue':
        await this.continueBuild(player);
        return;
      case 'chat':
      default:
        await this.routeChat(player, parsed.rest || parsed.args.join(' '));
    }
  }

  private async routeChat(player: string, text: string): Promise<void> {
    const session = this.sessions.get(player);
    const context = {
      hasPlan: Boolean(session?.plan),
      awaitingConfirm: session ? CONFIRM_STATES.includes(session.state) : false,
      designing: session?.state === 'designing',
    };
    if (!this.router) {
      await this.beginBuild(player, text);
      return;
    }
    const intent = await this.router.route(text, context);
    switch (intent.kind) {
      case 'confirm':
        await this.confirm(player);
        return;
      case 'cancel':
        await this.cancel(player);
        return;
      case 'build':
        await this.beginBuild(player, intent.request || text);
        return;
      case 'edit':
        await this.beginEdit(player, intent.request || text);
        return;
      case 'question':
        await this.reply(
          player,
          'I design and build structures. Try "!build a stone watchtower", "!materials", or "!help".',
        );
        return;
      default:
        await this.reply(player, 'I am here. Say "!build ..." and I will design something.');
    }
  }

  private async beginBuild(
    player: string,
    request: string,
    options: { extraContext?: string; maxSize?: Vec3 } = {},
  ): Promise<void> {
    // The host may have granted OP since the startup probe.
    if (this.gateway.opStatus() === false && (await this.gateway.probeOp()) !== true) {
      await this.reply(
        player,
        `I need to be OP to place blocks. A server operator can run: /op ${this.gateway.username}`,
      );
      return;
    }
    const existing = this.sessions.get(player);
    if (existing) {
      if (ACTIVE_STATES.includes(existing.state)) {
        await this.reply(
          player,
          'I am already working on a build for you. Use !cancel or !stop first.',
        );
        return;
      }
      if (CONFIRM_STATES.includes(existing.state)) {
        await this.reply(
          player,
          'You already have a preview waiting. Use !confirm or !cancel first.',
        );
        return;
      }
      this.stopPreview(existing);
    }
    const activeCount = [...this.sessions.values()].filter((session) =>
      ACTIVE_STATES.includes(session.state),
    ).length;
    if (activeCount >= this.config.safety.maxConcurrentSessions) {
      await this.reply(player, 'Too many builds are running right now. Try again shortly.');
      return;
    }
    const session: BuildSession = {
      player,
      state: 'designing',
      request,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      origin: [0, 64, 0],
      rotation: 0,
      rotationTouched: false,
      warnings: [],
      lastProgressAt: 0,
    };
    this.sessions.set(player, session);
    await this.design(session, request, options);
  }

  private async design(
    session: BuildSession,
    request: string,
    options: { extraContext?: string; maxSize?: Vec3 },
  ): Promise<void> {
    const player = session.player;
    const abort = new AbortController();
    session.abort = abort;
    await this.reply(
      player,
      `Designing "${request.slice(0, 120)}"... local models can take a little while.`,
    );
    try {
      const architect = options.maxSize
        ? new ArchitectClass({ ...this.architect.options, maxSize: options.maxSize })
        : this.architect;
      const result = await architect.generate(request, {
        signal: abort.signal,
        ...(options.extraContext ? { extraContext: options.extraContext } : {}),
      });
      if (abort.signal.aborted) return;
      session.plan = result.plan;
      session.provider = result.provider;
      session.model = result.model;
      session.usedFallback = result.usedFallback;
      session.warnings.push(...result.warnings);
      this.voxelize(session);
      if (this.critic) {
        const critique = await this.critic
          .review(result.plan, session.voxels!, {
            signal: abort.signal,
          })
          .catch(() => null);
        if (critique) {
          session.warnings.push(...critique.warnings);
          for (const issue of critique.issues.slice(0, 3)) {
            session.warnings.push(`Lint: ${issue.message}`);
          }
        }
      }
      const info = await this.gateway.getPlayer(player);
      if (info) session.position = info;
      session.state = 'review';
      session.updatedAt = Date.now();
      if (this.useSurvival(info)) {
        await this.assessMaterials(session);
      } else {
        await this.preparePreview(session);
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      session.state = 'failed';
      await this.reply(player, `I could not design that: ${errorMessage(error)}`);
      await this.audit.append({
        player,
        action: 'design',
        result: 'failed',
        detail: errorMessage(error),
      });
    }
  }

  private voxelize(session: BuildSession): void {
    if (!session.plan) throw new Error('No plan to voxelize');
    const result = voxelizePlan(session.plan, {
      registry: this.registry,
      maxBlocks: this.config.build.maxBlocks,
      allowFluids: this.config.build.allowFluids,
    });
    const errors = result.issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      throw new Error(
        `the plan did not voxelize: ${errors
          .slice(0, 4)
          .map((issue) => issue.message)
          .join('; ')}`,
      );
    }
    session.voxels = result.voxels;
    session.components = result.components;
    for (const issue of result.issues.filter((entry) => entry.severity === 'warning').slice(0, 3)) {
      session.warnings.push(issue.message);
    }
  }

  private useSurvival(info: PlayerSnapshot | null | undefined): boolean {
    if (!this.config.survival.enabled) return false;
    const mode = info?.gamemode ?? 'unknown';
    return mode !== 'creative' && mode !== 'spectator';
  }

  private scanOptions(): {
    includeArmor?: boolean;
    includeOffhand?: boolean;
    includeShulkerContents?: boolean;
  } {
    return {
      includeArmor: this.config.survival.includeArmor,
      includeOffhand: this.config.survival.includeOffhand,
      includeShulkerContents: this.config.survival.includeChests,
    };
  }

  private async refreshAssessment(session: BuildSession): Promise<QuartermasterAssessment> {
    if (!session.plan || !session.voxels || !session.components) {
      throw new Error('No plan is ready');
    }
    const scan = await scanInventory(this.gateway, session.player, this.scanOptions());
    if (!scan.ok) {
      session.warnings.push(`Inventory scan failed: ${scan.error ?? 'unknown error'}`);
    }
    const assessment = this.quartermaster.assess(
      session.plan,
      session.voxels,
      session.components,
      scan.items,
    );
    session.assessment = assessment;
    return assessment;
  }

  private async assessMaterials(session: BuildSession): Promise<void> {
    const assessment = await this.refreshAssessment(session);
    const advice = await this.quartermaster.advise(session.plan!, assessment);
    session.warnings.push(...advice.warnings);
    const shortages = Object.keys(assessment.report.shortages).length;
    if (shortages === 0 && assessment.report.coverage >= 0.9999) {
      await this.reply(
        session.player,
        `Materials: ${Math.round(assessment.report.coverage * 100)}% covered (${assessment.report.coveredBlocks}/${assessment.report.requiredBlocks} blocks).`,
      );
      await this.preparePreview(session);
      return;
    }
    session.state = 'review';
    await this.showOptions(session, advice.advice.message);
  }

  private async showOptions(session: BuildSession, message: string): Promise<void> {
    const assessment = session.assessment;
    if (!assessment) return;
    session.state = 'review';
    const lines = [
      message,
      '',
      `Coverage ${Math.round(assessment.report.coverage * 100)}% — missing: ${shortageList(assessment.report.shortages, 6).join(', ') || 'nothing'}.`,
      'Options:',
      ...assessment.options.map(
        (option) => `!${option.id} ${option.title} — ${option.description}`,
      ),
    ];
    if (assessment.options.length === 0) {
      lines.push('Collect the missing items, then use !recheck.');
    }
    await this.reply(session.player, lines.join('\n'));
  }

  private snapshotArea(session: BuildSession): { from: Vec3; to: Vec3 } {
    const compiled = session.compiled;
    if (!compiled) throw new Error('No compiled plan');
    const depth =
      session.plan?.terrain?.mode === 'none'
        ? 0
        : Math.max(0, session.plan?.terrain?.foundationDepth ?? 3);
    const from: Vec3 = [compiled.origin[0], compiled.origin[1] - depth, compiled.origin[2]];
    const to: Vec3 = [
      compiled.origin[0] + compiled.rotatedSize[0] - 1,
      compiled.origin[1] + compiled.rotatedSize[1] - 1,
      compiled.origin[2] + compiled.rotatedSize[2] - 1,
    ];
    return { from, to };
  }

  private async preparePreview(session: BuildSession): Promise<void> {
    if (!session.plan || !session.voxels) return;
    const player = session.player;
    const info = await this.gateway.getPlayer(player);
    if (info) session.position = info;
    const position = session.position?.position;
    if (!position && !session.anchorOverride) {
      await this.reply(player, 'I cannot see you on the server. Move closer and try again.');
      session.state = 'failed';
      return;
    }
    if (info && !session.rotationTouched) {
      session.rotation = rotationForFacing(info.facing);
    }
    const rotatedSize =
      session.rotation % 180 === 0
        ? session.plan.size
        : [session.plan.size[2], session.plan.size[1], session.plan.size[0]];
    const origin = await resolveAnchor(this.gateway, {
      playerPosition: position ?? [0, 64, 0],
      facing: info?.facing ?? 'north',
      rotatedSize: rotatedSize as Vec3,
      distance: this.config.build.anchorDistance,
      ...(session.anchorOverride ? { override: session.anchorOverride } : {}),
    });
    session.origin = origin;
    const compiled = compilePlan(session.plan, session.voxels, {
      origin,
      rotation: session.rotation,
      fillLimit: this.config.build.fillLimit,
      replace: true,
    });
    session.compiled = compiled;
    const footprint = planFootprint(compiled);
    const overlaps = this.regions.overlaps(footprint.from, footprint.to);
    if (overlaps.length > 0) {
      session.state = 'failed';
      await this.reply(
        player,
        `That area overlaps a protected region: ${overlaps
          .map((overlap) => overlap.region.name)
          .join(', ')}. Move or use !here.`,
      );
      return;
    }
    const quota = this.quotas.check(player, compiled.totalBlocks);
    if (!quota.allowed) {
      session.state = 'failed';
      await this.reply(
        player,
        `That build needs ${compiled.totalBlocks} blocks but your hourly quota has ${quota.remaining} left.`,
      );
      return;
    }
    session.state = 'awaiting_confirm';
    const lines: string[] = [];
    lines.push(
      `${session.plan.meta.name} — ${session.plan.size.join('x')}, ${compiled.totalBlocks} blocks, ${compiled.commands.length} commands.`,
    );
    if (session.assessment) {
      lines.push(`Materials: ${Math.round(session.assessment.report.coverage * 100)}% covered.`);
    }
    if (session.usedFallback) lines.push('Designed with the offline template fallback.');
    else if (session.provider)
      lines.push(`Provider: ${session.provider}/${session.model ?? 'unknown'}.`);
    for (const warning of [...new Set(session.warnings)].slice(0, 4))
      lines.push(`Note: ${warning}`);
    lines.push(
      `Preview at ${compiled.origin.join(' ')} rotated ${session.rotation}°. !confirm to build, !cancel to discard, !rotate 90 to turn, !here to move it to your feet.`,
    );
    await this.reply(player, lines.join('\n'));
    this.startPreview(session);
  }

  private startPreview(session: BuildSession): void {
    this.stopPreview(session);
    if (!session.compiled || session.state !== 'awaiting_confirm') return;
    const send = () => {
      if (!session.compiled || session.state !== 'awaiting_confirm') return;
      for (const command of previewCommands(session.compiled, session.player)) {
        try {
          this.gateway.chat(command.startsWith('/') ? command : `/${command}`);
        } catch {
          break;
        }
      }
    };
    send();
    session.previewTimer = setInterval(send, this.config.build.previewRefreshMs);
    session.previewTimer.unref?.();
  }

  private stopPreview(session: BuildSession): void {
    if (session.previewTimer) {
      clearInterval(session.previewTimer);
      session.previewTimer = undefined;
    }
  }

  private async confirm(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session) {
      await this.reply(player, 'There is no preview to confirm. Start with !build ...');
      return;
    }
    if (session.state === 'queued' || session.state === 'building') {
      await this.reply(player, 'That build is already queued or running. Use !stop to abort it.');
      return;
    }
    if (!CONFIRM_STATES.includes(session.state) || !session.plan || !session.compiled) {
      await this.reply(player, 'There is no preview to confirm. Start with !build ...');
      return;
    }
    if (
      this.config.survival.enabled &&
      session.assessment &&
      Object.keys(session.assessment.report.shortages).length > 0
    ) {
      await this.reply(
        player,
        'You are still missing materials. Pick one of the options or gather them, then !recheck.',
      );
      return;
    }
    this.stopPreview(session);
    session.state = 'queued';
    const ahead = this.queueSize();
    if (ahead > 0) await this.reply(player, `Build queued behind ${ahead} other build(s).`);
    void this.queue.add(async () => {
      if (session.state !== 'queued') return;
      await this.executeSession(session);
    });
  }

  private async executeSession(session: BuildSession): Promise<void> {
    const player = session.player;
    if (!session.plan || !session.voxels || !session.compiled) return;
    let snapshot;
    try {
      const area = this.snapshotArea(session);
      snapshot = await this.undo.capture(player, area.from, area.to, this.gateway);
    } catch (error) {
      session.warnings.push(`Could not snapshot for undo: ${errorMessage(error)}`);
    }
    let ledger: ChargeLedger | undefined;
    if (this.config.survival.enabled && session.position?.gamemode !== 'creative') {
      ledger = await this.charge(session);
      if (!ledger) {
        session.state = 'failed';
        return;
      }
    }
    session.state = 'building';
    session.abort = new AbortController();
    session.lastProgressAt = 0;
    await this.reply(
      player,
      `Building ${session.plan.meta.name}... ${session.compiled.totalBlocks} blocks.`,
    );
    const result = await this.executor.execute({
      player,
      plan: session.plan,
      compiled: session.compiled,
      voxels: session.voxels,
      verifySamples: this.config.build.verifySamples,
      signal: session.abort.signal,
      onProgress: (progress) => this.reportProgress(session, progress),
    });
    if (snapshot && (result.ok || result.commandsRun > 0)) {
      await this.undo.push(snapshot).catch((error) => {
        session.warnings.push(`Could not save undo: ${errorMessage(error)}`);
      });
    }
    if (ledger) {
      const placed = chargesForCommands(result.executed);
      for (const [item, count] of Object.entries(placed)) ledger.recordPlacement(item, count);
      if (!result.ok) {
        const refunds = ledger.refundable();
        if (Object.keys(refunds).length > 0) {
          for (const command of refundCommands(player, refunds)) {
            await this.gateway.run(command, { timeoutMs: 6_000 }).catch(() => undefined);
          }
          await this.reply(
            player,
            `Refunded unplaced materials: ${Object.entries(refunds)
              .map(([item, count]) => `${itemName(item)} x${count}`)
              .join(', ')}.`,
          );
        }
      }
    }
    this.quotas.consume(player, result.blocksPlaced);
    session.state = result.ok ? 'done' : result.aborted ? 'cancelled' : 'failed';
    await this.audit.append({
      player,
      action: 'build',
      result: result.ok ? 'ok' : result.aborted ? 'cancelled' : 'failed',
      planName: session.plan.meta.name,
      planHash: sha256(stableStringify(session.plan)),
      size: session.plan.size,
      blocks: result.blocksPlaced,
      ...(session.provider ? { provider: session.provider } : {}),
      ...(session.model ? { model: session.model } : {}),
      durationMs: result.durationMs,
      ...(result.error ? { detail: result.error } : {}),
    });
    if (result.aborted) {
      await this.reply(player, 'Build stopped.');
    } else if (result.ok) {
      const verification = result.verification
        ? ` Verified ${result.verification.matched}/${result.verification.sampled} samples.`
        : '';
      await this.reply(
        player,
        `Done: ${session.plan.meta.name} in ${Math.round(result.durationMs / 1000)}s, ${result.blocksPlaced} blocks.${verification} Use !undo if you want it removed.`,
      );
      for (const warning of result.warnings.slice(0, 3)) {
        await this.reply(player, `Note: ${warning}`);
      }
    } else {
      await this.reply(
        player,
        `The build failed after ${result.commandsRun} commands: ${result.error ?? 'unknown error'}. ${
          snapshot ? 'Use !undo to restore the site.' : ''
        }`,
      );
    }
  }

  private reportProgress(session: BuildSession, progress: BuildProgress): void {
    const now = Date.now();
    const isLast = progress.commandIndex >= progress.totalCommands;
    if (!isLast && now - session.lastProgressAt < this.config.chat.progressIntervalMs) return;
    session.lastProgressAt = now;
    const fraction =
      progress.totalCommands === 0 ? 0 : progress.commandIndex / progress.totalCommands;
    void this.reply(
      session.player,
      `${progress.phase}: ${progressBar(fraction)} ${progress.commandIndex}/${progress.totalCommands}`,
    );
  }

  private async charge(session: BuildSession): Promise<ChargeLedger | undefined> {
    if (!session.voxels) return undefined;
    const player = session.player;
    const scan = await scanInventory(this.gateway, player, this.scanOptions());
    const required = chargesForVoxels(session.voxels);
    const missing = Object.entries(required).filter(
      ([item, count]) => (scan.items[item] ?? 0) < count,
    );
    if (missing.length > 0) {
      await this.reply(
        player,
        `You are missing materials: ${missing
          .map(([item, count]) => `${itemName(item)} x${count - (scan.items[item] ?? 0)}`)
          .join(', ')}. Nothing was charged.`,
      );
      return undefined;
    }
    if (!this.config.survival.charge) return new ChargeLedger({ player });
    const plan = buildChargePlan(required, scan.items);
    const ledger = new ChargeLedger({ player });
    const failures: string[] = [];
    for (const entry of plan.items) {
      let removed = 0;
      for (const chunk of splitChargeCount(entry.count, 64)) {
        const result = await this.gateway.run(`clear ${player} ${entry.item} ${chunk}`, {
          timeoutMs: 8_000,
          silentTimeoutMs: 3_000,
        });
        const parsed = parseClearResponse(result.raw.join('\n'));
        if (!result.ok || parsed.removed < chunk) {
          failures.push(`${itemName(entry.item)} (needed ${chunk}, removed ${parsed.removed})`);
          break;
        }
        removed += parsed.removed;
      }
      ledger.recordCharge(entry.item, removed);
      if (failures.length > 0) break;
    }
    if (failures.length > 0) {
      await this.reply(
        player,
        `Charge failed: ${failures.join('; ')}. Refunding what was removed.`,
      );
      for (const command of ledger.refundCommands()) {
        await this.gateway.run(command, { timeoutMs: 6_000 }).catch(() => undefined);
      }
      return undefined;
    }
    session.chargePlan = plan;
    await this.reply(
      player,
      `Charged ${plan.totalItems} items (${plan.items.length} kinds). Stored in my ledger for refunds.`,
    );
    return ledger;
  }

  private async cancel(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session) {
      await this.reply(player, 'Nothing to cancel.');
      return;
    }
    if (session.state === 'queued' || session.state === 'building') {
      await this.reply(
        player,
        'That build is already running. An operator can use !stop to abort it.',
      );
      return;
    }
    session.abort?.abort();
    this.stopPreview(session);
    session.state = 'cancelled';
    session.updatedAt = Date.now();
    this.sessions.delete(player);
    await this.reply(player, 'Cancelled.');
    await this.audit.append({ player, action: 'cancel', result: 'cancelled' });
  }

  private async undoBuild(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (session && (ACTIVE_STATES.includes(session.state) || session.state === 'building')) {
      await this.reply(player, 'Wait for the current build to finish or use !stop.');
      return;
    }
    const result = await this.undo.undo(player, this.gateway, {
      fillLimit: this.config.build.fillLimit,
    });
    if (!result) {
      await this.reply(player, 'There is nothing in your undo history.');
      return;
    }
    await this.reply(player, `Restoring ${result.commands.length} boxes...`);
    const batch = await runCommandBatch(this.gateway, result.commands, {
      commandsPerSecond: this.config.build.commandsPerSecond,
      gameruleStatePath: join(this.undo.root, 'gamerules.json'),
      ...(this.logger ? { logger: this.logger } : {}),
    });
    if (batch.ok) {
      await this.reply(
        player,
        `Undo complete (${result.commands.length} boxes restored). Use !redo to put it back.`,
      );
      await this.audit.append({
        player,
        action: 'undo',
        result: 'ok',
        blocks: result.commands.length,
      });
    } else {
      await this.reply(player, `Undo failed: ${batch.error ?? 'unknown error'}`);
      await this.audit.append({
        player,
        action: 'undo',
        result: 'failed',
        ...(batch.error ? { detail: batch.error } : {}),
      });
    }
  }

  private async redoBuild(player: string): Promise<void> {
    const result = await this.undo.redo(player, this.gateway, {
      fillLimit: this.config.build.fillLimit,
    });
    if (!result) {
      await this.reply(player, 'There is nothing to redo.');
      return;
    }
    const batch = await runCommandBatch(this.gateway, result.commands, {
      commandsPerSecond: this.config.build.commandsPerSecond,
      gameruleStatePath: join(this.undo.root, 'gamerules.json'),
      ...(this.logger ? { logger: this.logger } : {}),
    });
    await this.reply(
      player,
      batch.ok ? 'Redo complete.' : `Redo failed: ${batch.error ?? 'unknown error'}`,
    );
    await this.audit.append({
      player,
      action: 'redo',
      result: batch.ok ? 'ok' : 'failed',
      ...(batch.error ? { detail: batch.error } : {}),
    });
  }

  private async stop(player: string): Promise<void> {
    if (!this.allowlist.isOp(player, this.config.chat.ops)) {
      await this.reply(player, 'Only a configured operator can stop builds.');
      return;
    }
    let stopped = 0;
    for (const session of this.sessions.values()) {
      if (ACTIVE_STATES.includes(session.state)) {
        session.abort?.abort();
        this.stopPreview(session);
        session.state = 'cancelled';
        stopped++;
      }
    }
    this.queue.clear();
    await this.reply(player, stopped > 0 ? `Stopped ${stopped} build(s).` : 'Nothing was running.');
    await this.audit.append({
      player,
      action: 'stop',
      result: 'ok',
      detail: `${stopped} session(s)`,
    });
  }

  private async showMaterials(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan || !session.voxels) {
      await this.reply(player, 'There is no active plan. Use !build first.');
      return;
    }
    const scan = await scanInventory(this.gateway, player, this.scanOptions());
    const report = computeMaterialReport(session.voxels, scan.items);
    await this.reply(player, this.quartermaster.formatReport(report));
  }

  private async showShop(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan || !session.voxels) {
      await this.reply(player, 'There is no active plan. Use !build first.');
      return;
    }
    const scan = await scanInventory(this.gateway, player, this.scanOptions());
    const report = computeMaterialReport(session.voxels, scan.items);
    const advice = await this.quartermaster.shoppingAdvice(report.required, scan.items, {
      maxItems: 8,
    });
    await this.reply(player, advice.message);
  }

  private async recheck(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan) {
      await this.reply(player, 'There is no active plan. Use !build first.');
      return;
    }
    if (!CONFIRM_STATES.includes(session.state)) {
      await this.reply(player, 'You can only recheck while a plan is being reviewed.');
      return;
    }
    if (!this.useSurvival(session.position)) {
      await this.reply(player, 'Survival material planning is not active for you.');
      return;
    }
    await this.assessMaterials(session);
  }

  private async showModel(player: string): Promise<void> {
    const chain = this.architect.options.chain;
    const session = this.sessions.get(player);
    const lines: string[] = [];
    if (session?.provider) {
      lines.push(`This plan: ${session.provider}/${session.model ?? 'unknown'}.`);
    }
    if (!chain) {
      lines.push('No LLM chain is configured; deterministic templates are used.');
    } else {
      lines.push(
        `Provider chain: ${chain.providers.map((provider) => `${provider.name}/${provider.model}`).join(' → ')}`,
      );
      try {
        const available = await chain.available();
        lines.push(
          `Available now: ${available.map((provider) => provider.name).join(', ') || 'none (templates only)'}.`,
        );
      } catch {
        lines.push('Availability check failed.');
      }
    }
    await this.reply(player, lines.join('\n'));
  }

  private async rotate(player: string, args: string[]): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan || !session.compiled) {
      await this.reply(player, 'There is no preview to rotate.');
      return;
    }
    if (!CONFIRM_STATES.includes(session.state)) {
      await this.reply(player, 'The plan is busy; wait until the preview is ready.');
      return;
    }
    let rotation: Rotation;
    const token = (args[0] ?? '').toLowerCase();
    if (!token) rotation = ((session.rotation + 90) % 360) as Rotation;
    else if (token === 'left') rotation = ((session.rotation + 270) % 360) as Rotation;
    else if (token === 'right') rotation = ((session.rotation + 90) % 360) as Rotation;
    else {
      const value = Number(token);
      if (![0, 90, 180, 270].includes(value)) {
        await this.reply(player, 'Rotation must be 0, 90, 180, 270, left or right.');
        return;
      }
      rotation = value as Rotation;
    }
    session.rotation = rotation;
    session.rotationTouched = true;
    await this.preparePreview(session);
  }

  private async setAnchorHere(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan) {
      await this.reply(player, 'There is no preview to move.');
      return;
    }
    const info = await this.gateway.getPlayer(player);
    if (!info) {
      await this.reply(player, 'I cannot see you on the server.');
      return;
    }
    session.position = info;
    session.anchorOverride = [
      Math.floor(info.position[0]),
      Math.floor(info.position[1]),
      Math.floor(info.position[2]),
    ];
    await this.preparePreview(session);
  }

  private async setAnchorAt(player: string, args: string[]): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan) {
      await this.reply(player, 'There is no preview to move.');
      return;
    }
    if (args.length < 3) {
      await this.reply(player, 'Usage: !at <x> <y> <z>');
      return;
    }
    const values = args.slice(0, 3).map(Number);
    if (!values.every((value) => Number.isInteger(value))) {
      await this.reply(player, 'Coordinates must be whole numbers.');
      return;
    }
    session.anchorOverride = [values[0]!, values[1]!, values[2]!];
    await this.preparePreview(session);
  }

  private async protect(player: string, args: string[]): Promise<void> {
    if (!this.allowlist.isOp(player, this.config.chat.ops)) {
      await this.reply(player, 'Only a configured operator can protect regions.');
      return;
    }
    const name = args[0] ?? '';
    if (!name) {
      await this.reply(player, 'Usage: !protect <name> [radius]');
      return;
    }
    const radius = Math.max(1, Math.min(64, Number(args[1]) || 16));
    const info = await this.gateway.getPlayer(player);
    if (!info) {
      await this.reply(player, 'I cannot see you on the server.');
      return;
    }
    const from: Vec3 = [info.position[0] - radius, info.position[1] - 8, info.position[2] - radius];
    const to: Vec3 = [info.position[0] + radius, info.position[1] + 32, info.position[2] + radius];
    const region = await this.regions.add(name, player, from, to);
    await this.reply(
      player,
      `Protected "${region.name}" from ${region.from.join(' ')} to ${region.to.join(' ')}. Builds cannot overlap it.`,
    );
  }

  private async unprotect(player: string, args: string[]): Promise<void> {
    if (!this.allowlist.isOp(player, this.config.chat.ops)) {
      await this.reply(player, 'Only a configured operator can remove protected regions.');
      return;
    }
    const name = args[0] ?? '';
    if (!name) {
      await this.reply(player, 'Usage: !unprotect <name>');
      return;
    }
    const removed = await this.regions.remove(name);
    await this.reply(player, removed ? `Removed region "${name}".` : `No region named "${name}".`);
  }

  private async listRegions(player: string): Promise<void> {
    const regions = this.regions.list();
    if (regions.length === 0) {
      await this.reply(player, 'No protected regions.');
      return;
    }
    await this.reply(
      player,
      regions
        .map(
          (region) =>
            `${region.name} (${region.owner}): ${region.from.join(' ')} → ${region.to.join(' ')}`,
        )
        .join('\n'),
    );
  }

  private async sendPreviewNow(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.compiled || !CONFIRM_STATES.includes(session.state)) {
      await this.reply(player, 'There is no preview to redraw.');
      return;
    }
    for (const command of previewCommands(session.compiled, player)) {
      this.gateway.chat(command.startsWith('/') ? command : `/${command}`);
    }
    await this.reply(player, 'Preview redrawn.');
  }

  private async chooseOption(player: string, token: string): Promise<void> {
    const session = this.sessions.get(player);
    const assessment = session?.assessment;
    if (!session || !assessment) {
      await this.reply(player, 'There are no options to choose from.');
      return;
    }
    const index = Number(token.replace(/^!/, ''));
    const option =
      assessment.options.find((entry) => entry.id === String(index)) ??
      assessment.options[index - 1];
    if (!option) {
      await this.reply(player, `Pick a number from 1 to ${assessment.options.length}.`);
      return;
    }
    switch (option.kind) {
      case 'gather':
        await this.showShop(player);
        return;
      case 'scale':
        await this.applyScale(session, option);
        return;
      case 'partial':
        await this.applyPartial(session, option);
        return;
      case 'substitute':
      case 'mixed':
        await this.applySubstitutions(session, option);
        return;
      default:
        await this.reply(player, 'That option is not implemented yet.');
    }
  }

  private async applySubstitutions(
    session: BuildSession,
    option: QuartermasterOption,
  ): Promise<void> {
    if (!session.plan || !option.substitutions?.length) {
      await this.reply(session.player, 'There are no substitutions to apply.');
      return;
    }
    const map = substitutionMap(option.substitutions);
    const plan = remapPlan(session.plan, map, this.registry);
    try {
      session.plan = plan;
      this.voxelize(session);
      session.warnings.push(
        ...option.substitutions.map((pair) => `Substituted ${pair.from} → ${pair.to}.`),
      );
      if (this.useSurvival(session.position)) {
        await this.recheckAssessment(session);
      } else {
        await this.preparePreview(session);
      }
      await this.reply(session.player, 'Applied substitutions.');
    } catch (error) {
      await this.reply(session.player, `Substitution failed: ${errorMessage(error)}`);
    }
  }

  private async recheckAssessment(session: BuildSession): Promise<void> {
    const assessment = await this.refreshAssessment(session);
    if (Object.keys(assessment.report.shortages).length === 0) {
      await this.preparePreview(session);
      return;
    }
    const advice = await this.quartermaster.advise(session.plan!, assessment);
    await this.showOptions(session, advice.advice.message);
  }

  private async applyScale(session: BuildSession, option: QuartermasterOption): Promise<void> {
    const factor = option.scaleFactor ?? 0.75;
    const size = session.plan?.size ?? [10, 10, 10];
    const maxSize: Vec3 = [
      Math.max(3, Math.floor(size[0] * factor)),
      Math.max(3, Math.floor(size[1] * factor)),
      Math.max(3, Math.floor(size[2] * factor)),
    ];
    this.stopPreview(session);
    this.sessions.delete(session.player);
    await this.beginBuild(session.player, session.request, {
      maxSize,
      extraContext: `Design a smaller version, at most ${maxSize.join('x')} blocks. Preserve the style and main features.`,
    });
  }

  private async applyPartial(session: BuildSession, option: QuartermasterOption): Promise<void> {
    if (!session.plan || !session.components || !session.voxels) return;
    const ids =
      option.componentIds && option.componentIds.length > 0
        ? option.componentIds
        : (session.assessment?.partial.componentIds ?? []);
    if (ids.length === 0) {
      await this.reply(session.player, 'No component subset is available.');
      return;
    }
    session.fullVoxels = session.voxels;
    session.fullComponents = session.components;
    const voxels = subsetVoxels(session.components, ids);
    if (voxels.size === 0) {
      await this.reply(session.player, 'Those components are empty.');
      return;
    }
    session.voxels = voxels;
    session.partial = true;
    session.assessment = undefined;
    await this.reply(
      session.player,
      `Partial build: ${ids.join(', ')}. You can use !continue later to review the full plan again.`,
    );
    await this.preparePreview(session);
  }

  private async continueBuild(player: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan || !session.fullVoxels || !session.fullComponents) {
      await this.reply(player, 'There is no partial build to extend.');
      return;
    }
    session.voxels = session.fullVoxels;
    session.components = session.fullComponents;
    session.partial = false;
    session.fullVoxels = undefined;
    session.fullComponents = undefined;
    session.assessment = undefined;
    if (this.useSurvival(session.position)) {
      await this.assessMaterials(session);
    } else {
      await this.preparePreview(session);
    }
  }

  private async beginEdit(player: string, request: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session?.plan) {
      await this.beginBuild(player, request);
      return;
    }
    if (ACTIVE_STATES.includes(session.state)) {
      await this.reply(player, 'Wait for the current design/build to finish or use !cancel.');
      return;
    }
    if (this.architect.paletteOnly(request)) {
      const edited = this.architect.applyPaletteEdit(session.plan, request);
      if (edited.changedRoles.length > 0) {
        try {
          session.plan = edited.plan;
          this.voxelize(session);
          session.assessment = undefined;
          session.request = `${session.request}. ${request}`;
          await this.reply(player, edited.summary);
          if (this.useSurvival(session.position)) await this.assessMaterials(session);
          else await this.preparePreview(session);
          return;
        } catch (error) {
          await this.reply(player, `Palette edit failed: ${errorMessage(error)}`);
          return;
        }
      }
    }
    const context = this.architect.summarizePlan(session.plan);
    await this.beginBuild(player, `${session.request}\nEdit request: ${request}`, {
      extraContext: `The current plan is:\n${context}\nApply the edit request while keeping the overall structure.`,
    });
  }

  private helpText(): string {
    const p = this.config.chat.prefix;
    return [
      'BlockSmith — chat-driven builds',
      `${p}build <description> — design a structure`,
      `${p}confirm / ${p}cancel — accept or discard the preview`,
      `${p}edit <change> — modify the current plan`,
      `${p}rotate [0|90|180|270|left|right], ${p}here, ${p}at <x y z> — move the preview`,
      `${p}undo / ${p}redo — restore or re-apply the last build`,
      `${p}materials, ${p}shop, ${p}recheck — survival material reports`,
      `${p}1 … ${p}9 — choose a shortage option`,
      `${p}continue — extend a partial build`,
      `${p}model — show the LLM chain, ${p}stop — abort builds (ops)`,
      `${p}protect <name> [radius], ${p}unprotect <name>, ${p}regions`,
      'You can also address me directly, e.g. "BlockSmith build a small cottage".',
    ].join('\n');
  }

  private async reply(player: string, message: string): Promise<void> {
    try {
      await this.gateway.tell(player, message);
    } catch (error) {
      this.logger?.warn({ err: errorMessage(error), player }, 'Could not send chat message');
    }
  }
}
