# BlockSmith

**Chat-driven Minecraft building.** Type a request in normal Minecraft chat and
a bot player designs a structure, validates it, shows a particle preview, and
builds it with vanilla `/fill` and `/setblock` commands. No client mods, no
WorldEdit, no schematic files.

```
Player:  !build a medieval watchtower, 7x7, stone bricks, about 20 tall, with a spiral staircase
Agent:   Designing "a medieval watchtower..."... local models can take a little while.
Agent:   Plan ready: "Watchtower", 7x20x7, 1,184 blocks. Preview shown with particles.
         Say !confirm to build, !rotate 90, or !cancel.
Player:  !confirm
Agent:   Building... 25% 50% 75% done. Say !undo to revert.
```

The LLM never talks to the game. It produces a constrained JSON plan that is
validated, voxelized, linted, compiled and executed by deterministic code.

## Features

- **Natural-language builds** with staged generation: design brief, one
  component at a time, deterministic validation, and repair loops.
- **Local-first LLM** through Ollama by default. NVIDIA NIM, OpenAI-compatible and Anthropic
  providers are drop-in alternatives. A mock provider and deterministic
  templates keep everything usable without a model.
- **Validated output**: block/state checks against `minecraft-data`, palette
  resolution, rotation/mirroring with block-state transforms, floating and
  attachment checks.
- **Safe execution**: size/block/command/time caps, rate limiting, protected
  regions, per-player quotas, audit log, snapshot-based undo/redo, completion
  verification.
- **Creative and survival**: creative builds immediately; survival mode scans
  the player's inventory, charges materials, refunds on failure, and the
  Quartermaster offers gathering lists, substitutions, smaller designs and
  partial builds.
- **Works with TLauncher and the official launcher** in LAN worlds, and with
  dedicated Java servers. Java Edition only.

## Interactive installation

In a checkout with Node.js 22+ and pnpm 9+ installed, run:

```powershell
node setup.mjs
```

This checks the tools, installs missing project dependencies from the lockfile,
builds the CLI and opens a five-step wizard. Use `node setup.mjs --install`
to repeat dependency installation after a lockfile change. To rerun just
the wizard after building, use `node dist/index.js setup`.

1. Choose Docker, official LAN, TLauncher LAN or a dedicated Java server.
   For LAN, enable cheats and enter the port Minecraft displays.
2. Select the login accepted by the server. Microsoft login requires a
   separate Java account. Offline mode is for trusted private servers.
3. Pick a model or use templates. Set cloud keys in your shell before
   starting the bot. See [NVIDIA NIM setup](#nvidia-nim-setup).
4. Enter your **player** name for the allowlist and choose terrain and
   inventory settings. The wizard defaults to keeping terrain.
5. Review and save, check connectivity, or start immediately. Type
   `/quit` to cancel. Replacing the profile creates a timestamped backup.

The wizard writes `.blocksmith/local.yaml`, ignored by Git. Microsoft
profiles include the login email. Keep the file and backups private.
The installer does not install Minecraft, accept the Minecraft EULA,
start Docker, or download model weights.

```powershell
pnpm.cmd run doctor               # check Java status, routing and provider availability
pnpm.cmd run play                 # launch with the saved profile
pnpm.cmd run play --port 54321    # override a changed LAN port
```

The status check does not log in or verify OP. After the bot joins, grant
it OP where required, then try `!help`, `!build a cottage` and `!confirm`.
The existing `pnpm dev` command still uses `config/default.yaml` unless
you pass `-c .blocksmith/local.yaml` or set `BLOCKSMITH_CONFIG`.

### Java compatibility

The official launcher and TLauncher can both use the same Java server.
Keep your game on the server's version. Only the bot uses translation.

| Java server | Bot connection |
| --- | --- |
| 1.20.4 | Direct, recommended for a first build |
| Other supported Mineflayer releases through 26.1 | Direct, experimental |
| 26.2, 26.3, 26.4, 26.4.1 | Experimental translation to a 26.1 client with [ViaProxy 3.5.1](https://github.com/ViaVersion/ViaProxy/releases/tag/v3.5.1) or server-side ViaVersion + ViaBackwards |

**For 26.2 through 26.4.1**, open a LAN world with cheats or start your
dedicated server. Install Java 21+ for local translation. Set `JAVA_HOME`
to the JDK directory if necessary.

1. Run `node setup.mjs`. Select the LAN launcher or dedicated server.
   Enter the actual server host and port. Type `auto` at the version
   prompt to probe the server or enter its exact release manually.
2. Select **ViaProxy** for vanilla LAN or servers without translation.
   Use **ViaBackwards** only if the server already has compatible versions of
   [ViaVersion](https://github.com/ViaVersion/ViaVersion/releases) and
   [ViaBackwards](https://github.com/ViaVersion/ViaBackwards/releases).
3. Select the authentication required by the server. Use the bot's in-game
   name for ViaProxy. Choose **Save profile**.
4. For ViaProxy, run `pnpm.cmd run compat install`. This downloads the
   pinned JAR and checks its SHA-256 before execution. Microsoft users
   also run `pnpm.cmd run compat account`, add a separate licensed bot
   account under **Accounts**, then close the window. The first account
   has index 0. Do not start the GUI proxy manually. Offline mode is only
   for private servers that accept offline players.
5. Run `pnpm.cmd run doctor` and `pnpm.cmd run play`. BlockSmith starts
   and stops its local proxy automatically. Join the original game port
   as your player. Grant the bot OP, then try `!help` and `!build a cottage`.

The local proxy listens on `127.0.0.1:25568` without local authentication.
Only use it on a trusted computer. Other local processes can use the selected
account while the proxy is running. Never forward that port. Keep the
`.blocksmith/viaproxy` account files private.

Translation limits block selection, item recognition and undo snapshots to
the 26.1 registry. New blocks may appear as substitutes. Test on a copy
of the world and avoid placing builds over newer blocks or containers.
Never open a newer save in an older game.

| Command | Purpose |
| --- | --- |
| `pnpm run compat` | List installed dependencies and translation routes |
| `pnpm run compat updates` | Compare installed protocol packages with npm |
| `pnpm run compat detect --host 127.0.0.1 --port 54321` | Detect the advertised Java protocol |
| `pnpm run test:compat` | Exercise a real ViaProxy and Mineflayer against local status and offline login fixtures for all four releases |

The compatibility test ends before world configuration. It does not exercise
Microsoft authentication, server plugins or in-world building.

## Requirements

| Requirement               | Notes                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| Minecraft Java Edition    | Tested with 1.20.4; Mineflayer auto-detects the protocol.                                          |
| Node.js 22+               | `node --version`                                                                                   |
| pnpm 9+                   | `npm install -g pnpm@10` then `pnpm --version`                                                      |
| A bot identity            | Offline username (LAN/offline server) or a Microsoft account that owns Java Edition.               |
| Operator/cheats           | The bot needs OP to run `/fill`, `/setblock`, `/gamerule`, `/forceload`, `/data get` and `/clear`. |
| Ollama (optional)         | Recommended for real prompts. Without it, deterministic templates are used.                        |
| Docker Desktop (optional) | For the bundled development server.                                                                |

## Quick start (dedicated dev server, ~10 minutes)

This is the fastest path. It uses the included offline-mode vanilla server.

```bash
pnpm install
docker compose up -d --wait
```

Wait until the server logs say `Done` (the first start downloads the server and
can take a few minutes):

```bash
docker compose logs -f minecraft
```

The compose file pre-opts `BlockSmith` by its offline UUID. If the bot still is
not op, reset the entry from the container:

```bash
docker compose exec minecraft rcon-cli deop BlockSmith
docker compose exec minecraft rcon-cli op BlockSmith
```

If you change `connection.username`, set `MC_OPS` to that player's offline UUID
(or just run `/op <name>` once the bot has joined). To use Paper instead of
vanilla:

```bash
MC_TYPE=PAPER docker compose up -d --wait
```

Install a local model (skip this and BlockSmith will use its deterministic
templates):

```bash
ollama pull qwen2.5-coder:7b
pnpm dev -- model
```

Start the bot:

```bash
pnpm dev
```

The bot connects to `localhost:25565` as `BlockSmith`. Join `localhost` in
Minecraft. In chat:

```
!build a small oak cottage with a gable roof and two windows
```

Wait for the preview, then `!confirm`. Use `!undo` to revert.

> The dev server uses `ONLINE_MODE=false`. Anyone who can reach it can claim
> any username. It is bound to `127.0.0.1` on purpose. Do not expose it to the
> internet.

## Setup guides

### Windows first run

For the bundled Docker server use a **new Java 1.20.4 test world**.
For Java 26.2 through 26.4.1 follow [Java compatibility](#java-compatibility).
Keep newer saves separate and never open them with an older client.

In PowerShell, from the project directory, check the installation without
connecting to Minecraft:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev -- --help
pnpm.cmd dev -- dry-run --prompt "a small oak cottage" --out cottage.txt
```

For one account, use the local Docker server above with Docker Desktop running.
Review the Minecraft EULA before starting it (Compose sets `EULA=TRUE`).
Join `127.0.0.1:25565` in Multiplayer, then start the bot in PowerShell:

```powershell
pnpm.cmd dev -- --host 127.0.0.1 --port 25565
```

Wait for `BlockSmith is ready`. Stand near the bot on open ground and try
`!help`, then `!build a small oak cottage`. Check the preview before
`!confirm`. The default terrain mode flattens the site. Use `!cancel` to
discard the preview. Stop the bot with Ctrl+C and the local server with
`docker compose stop`.

### A. LAN world + TLauncher (offline auth)

1. Create or open a singleplayer Java world.
2. Press **Esc → Open to LAN**, enable **Allow Cheats**, and start it. Note the
   port in chat (`Local game hosted on port 54321`, for example).
3. From the project directory, start the bot with that port:

   ```bash
   pnpm dev -- --port 54321
   ```

   The default `connection.auth: offline` requires a world accepting offline
   players. For a world requiring Microsoft login, use section B.
   If the bot runs on another machine, add `--host <host-LAN-IP>`.

4. In the world, op the bot. The world host can type:

   ```
   /op BlockSmith
   ```

5. Type `!build a cozy spruce cabin` in chat. The anchor defaults to a spot in
   front of you; use `!here`, `!at <x y z>` or `!rotate 90` to adjust the
   preview before `!confirm`.

The LAN port changes every time the world is opened, so pass `--port` again (or
put it in your own config file).

### B. LAN world + official Microsoft account

The bot needs its own Microsoft account that owns Minecraft Java Edition. It
does not need to be a separate purchase if you use an account you already own,
but the bot and the player cannot be the same account at the same time.

1. Open a new Creative world to LAN with cheats enabled. Note the port in
   chat. In your config file (or `config/default.yaml`), set:

   ```yaml
   connection:
     host: localhost
     port: 54321 # the LAN port shown in chat
     username: you@example.com
     auth: microsoft
   ```

2. Start the bot:

   ```bash
   pnpm dev
   ```

   The first login prints a device-code URL and code. Open the URL, sign in
   with the bot's Microsoft account, and approve the login. Tokens are cached
   for later runs.

3. Run `/op <bot-player-name>` using the bot's in-game name. If the LAN
   host does not offer `/op`, try `!help` with cheats enabled. If the bot
   still lacks permission, use the dedicated server instructions above.
   After granting OP, retry `!build` without restarting the bot.

4. Build with `!build ...`. If you see a Microsoft authentication error, verify
   that the account owns Java Edition and retry with a fresh device code.

Do not enable Microsoft auth on a shared/public machine unless you are
comfortable with the token cache on that machine.

### C. Dedicated server

Use any Paper/Spigot/vanilla Java server that allows bots and operators.

1. Copy `config/default.yaml` to `config/my-server.yaml` and edit:

   ```yaml
   connection:
     host: play.example.net
     port: 25565
     username: BlockSmith
     auth: offline # microsoft if the server has online-mode=true
     version: auto
   ```

2. Start the bot from the repo:

   ```bash
   pnpm dev -- --config config/my-server.yaml
   ```

3. From the server console (or as an existing op), run:

   ```
   op BlockSmith
   ```

4. In game, `!build a stone bridge over the river`.

Notes:

- On an `online-mode=true` server, set `auth: microsoft`; offline auth will be
  rejected.
- Some public servers prohibit bots or restrict `/fill` for operators. Get
  permission and check the server rules first.
- If the server limits fill volume, lower `build.fillLimit` (for example
  `16384`) and raise `build.maxCommandsPerBuild` if needed.
- The bot uses the server's command feedback to detect success. If a plugin
  hides it, the executor falls back to end-of-build block sampling.

### D. Run without an LLM

No Ollama installation is required for a first build. When every configured
provider is unavailable, the architect uses deterministic templates chosen by
keywords: **Cottage**, **Watchtower**, **Stone Bridge**, **Castle Wall**,
**Reinforced Bunker**, **Farm Plot** and **Town Fountain**. The plan still goes
through validation, linting, preview and execution.

To disable templates and fail loudly instead:

```yaml
llm:
  fallbackToTemplates: false
```

To use a cloud provider, change the chain and set the key in your shell:

```yaml
llm:
  chain: [openai_compat]
  openai_compat:
    baseUrl: https://api.openai.com/v1
    model: gpt-4o-mini
    apiKeyEnv: OPENAI_API_KEY
```

```powershell
$env:OPENAI_API_KEY = "sk-..."
pnpm dev
```

Anthropic works the same way with `chain: [anthropic]` and
`ANTHROPIC_API_KEY`.

## NVIDIA NIM setup

The [NIM preset](config/nvidia.yaml) sends build prompts to NVIDIA's hosted
Nemotron 3 Ultra model. It tries local Ollama if NIM fails, then templates.
The default configuration keeps using Ollama alone.

1. Generate an API key on [NVIDIA Build](https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b).
2. Run these commands in the project directory in PowerShell. The key stays
   in the current shell environment. Keep it out of Git and Minecraft chat.

   ```powershell
   $env:NVIDIA_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'NVIDIA API key' -AsSecureString)).Password
   pnpm.cmd dev -- model -c config/nvidia.yaml
   pnpm.cmd dev -- dry-run -c config/nvidia.yaml --prompt "a small oak cottage" --out cottage.txt
   ```

3. Check that the dry run reports `nvidia_nim`. The model probe checks the
   catalog only. A successful dry run can also come from a fallback.
4. Start your Minecraft server, then run the bot in the same shell. Replace
   `25565` with the port shown in chat for a LAN world.

   ```powershell
   pnpm.cmd dev -- -c config/nvidia.yaml --host 127.0.0.1 --port 25565
   ```

If you already have a custom server config, set `llm.chain` to
`[nvidia_nim, ollama]` in that file instead. See the [provider settings](docs/configuration.md#llmnvidia_nim).

## Ollama setup

1. Install Ollama from <https://ollama.com/download> (the desktop app starts
   the server automatically).
2. Pull an instruction-tuned model with good JSON adherence:

   ```bash
   ollama pull qwen2.5-coder:7b
   ```

   7B–14B coder/instruct models are a reasonable starting point; larger models
   generally produce better plans. Model names change over time, so keep them
   in config rather than hardcoding them.

3. Point BlockSmith at the model in `config/default.yaml`:

   ```yaml
   llm:
     chain: [ollama]
     ollama:
       baseUrl: http://localhost:11434
       model: qwen2.5-coder:7b
       capability: small
       numCtx: 8192
       timeoutMs: 180000
   ```

4. Check availability and installed models:

   ```bash
   pnpm dev -- model
   ```

If the model is missing, the command prints the matching `ollama pull` hint.
If Ollama is stopped, the provider chain reports it and the architect falls
back to templates (unless `fallbackToTemplates` is false).

## In-game commands

The default prefix is `!` (configurable). You can also address the bot by name:
`BlockSmith build a small cottage`.

| Command                                  | Description                                                      |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `!build <description>`                   | Design a structure and show a preview.                           |
| `!confirm` / `!cancel`                   | Accept and build the preview, or discard it.                     |
| `!edit <change>`                         | Modify the current plan ("make the roof spruce", "add windows"). |
| `!rotate [0\|90\|180\|270\|left\|right]` | Rotate the pending build (no argument rotates 90°).              |
| `!here` / `!at <x> <y> <z>`              | Move the preview anchor.                                         |
| `!undo` / `!redo`                        | Restore or re-apply the previous build.                          |
| `!materials`                             | Bill of materials vs. the player's inventory.                    |
| `!shop`                                  | Gathering/crafting list for missing materials.                   |
| `!recheck`                               | Re-scan the inventory after gathering and re-evaluate.           |
| `!1` … `!9`                              | Choose a Quartermaster option.                                   |
| `!continue`                              | Extend a partial build as materials allow.                       |
| `!model`                                 | Show the configured provider chain and current availability.     |
| `!preview`                               | Redraw the particle preview immediately.                         |
| `!protect <name> [radius]`               | Protect a box around you (default radius 16, ops only).          |
| `!unprotect <name>` / `!regions`         | Remove or list protected regions (ops only).                     |
| `!stop`                                  | Abort queued/running builds (ops/allowlisted).                   |
| `!help`                                  | Command list.                                                    |

Aliases such as `!b`, `!c`, `!u`, `!m` and `!1` are accepted. Ordinary chat
that is not addressed to the bot is routed through the optional intent router
when no command word is used.

## Preview, confirm and undo

- `!build` compiles and validates the plan, draws its bounding box with
  particles and asks for confirmation. The preview expires after
  `chat.confirmTimeoutMs` (10 minutes by default).
- `!confirm` snapshots the footprint, charges materials in survival, then
  executes phased `/fill`/`/setblock` commands with rate limiting.
- After building, BlockSmith samples blocks through the bot and retries
  affected boxes once if a mismatch is found.
- `!undo` restores the snapshot (multi-level, `storage.undoDepth`);
  `!redo` re-applies it. Snapshots are gzipped JSON under `.blocksmith/undo/`.
- Container contents, sign text and entities are **not** captured by undo.
  Keep backups of anything valuable.

## CLI

```text
pnpm dev -- --help
pnpm dev -- dry-run <plan.json> [--origin x,y,z] [--rotate 90] [--out build.txt]
pnpm dev -- dry-run --prompt "a small medieval watchtower" --out tower.txt
pnpm dev -- model
pnpm dev -- inventory <player>
pnpm dev -- info <player>
```

| Command        | Purpose                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| _(no command)_ | Connect and run the chat bot.                                                                              |
| `dry-run`      | Validate, voxelize and compile a plan without connecting. Includes terrain commands unless `--no-terrain`. |
| `model`        | Probe each configured provider and list installed Ollama models.                                           |
| `inventory`    | Connect and print a player's inventory via `/data get`.                                                    |
| `info`         | Connect and print a player's gamemode, position and facing.                                                |

Dry-run examples:

```bash
pnpm dev -- dry-run data/examples/cottage.json --origin 100,70,-40 --out cottage.txt
pnpm dev -- dry-run data/examples/bridge.json --rotate 90 --json
```

The four plans in `data/examples/` are hand-written and validated:
`cottage.json`, `watchtower.json`, `bridge.json`, `fountain.json`.

On PowerShell, quote comma-separated values: `--origin "100,70,-40"`.

## Configuration

BlockSmith loads `config/default.yaml` by default. Override it with `--config`
or the `BLOCKSMITH_CONFIG` environment variable:

```bash
pnpm dev -- --config config/my-server.yaml
```

Any unknown key is rejected, and environment placeholders are expanded:

```yaml
connection:
  host: ${MC_HOST:-localhost}
  port: ${MC_PORT:-25565}
llm:
  openai_compat:
    apiKey: ${OPENAI_API_KEY}
```

Common settings:

| Key                         | Default               | Meaning                                                            |
| --------------------------- | --------------------- | ------------------------------------------------------------------ |
| `connection.host` / `port`  | `localhost` / `25565` | Server address.                                                    |
| `connection.username`       | `BlockSmith`          | Bot player name (or Microsoft email).                              |
| `connection.auth`           | `offline`             | `offline` or `microsoft`.                                          |
| `connection.version`        | `auto`                | Protocol version; `auto` lets Mineflayer detect it.                |
| `chat.prefix`               | `!`                   | Command prefix.                                                    |
| `chat.allowlist`            | `[]`                  | Allowed player names; empty means everyone.                        |
| `chat.ops`                  | `[]`                  | Players allowed to protect regions/stop builds.                    |
| `llm.chain`                 | `[ollama]`            | Ordered providers: `ollama`, `nvidia_nim`, `openai_compat`, `anthropic`, `mock`. |
| `llm.fallbackToTemplates`   | `true`                | Use deterministic templates when models fail.                      |
| `build.maxSize`             | `[64,64,64]`          | Maximum plan dimensions.                                           |
| `build.maxBlocks`           | `50000`               | Maximum placed blocks.                                             |
| `build.commandsPerSecond`   | `10`                  | Command pacing. Lower it if the server kicks the bot for spam.     |
| `build.fillLimit`           | `32768`               | Maximum volume per `/fill`.                                        |
| `build.allowFluids`         | `false`               | Allow water/lava in plans.                                         |
| `build.terrain`             | `flatten`             | Site preparation: `flatten`, `adapt` (experimental) or `none`.     |
| `survival.enabled`          | `false`               | Enable inventory scanning, charging and the Quartermaster.         |
| `safety.quotaBlocksPerHour` | `100000`              | Per-player block quota.                                            |
| `storage.undoDepth`         | `5`                   | Number of undo snapshots to keep.                                  |

The full reference (all keys, defaults and examples) is in
[`docs/configuration.md`](docs/configuration.md).

## Survival mode

Survival support is opt-in:

```yaml
survival:
  enabled: true
  charge: true
  execution: commands
```

When the player is not in creative, `!build` scans their inventory, compares it
with the bill of materials and shows options:

1. **Gather** — a shopping list with crafting/smelting steps from
   `data/sourcing.json`.
2. **Substitute** — swaps blocks for available members of the same material
   set (stairs, slabs and doors follow the planks).
3. **Smaller** — asks the Architect to redesign under a smaller size cap.
4. **Partial** — builds the components/phases that fit and saves the rest for
   `!continue`.
5. **Mixed** — applies available substitutions and gathers the remainder.

`!confirm` charges the exact items with `/clear`, verifies the removal, then
builds. If the build fails partway, the unplaced fraction is refunded. The bot
must be OP; the materials are charged from the requesting player, not from the
bot.

Physical placement (pathfinding and scaffolding) is a documented stretch goal
and is not implemented; `execution: physical` is reserved for it.

## Safety and permissions

- **OP is required.** The bot can place and remove blocks anywhere it can
  reach. Only run it on a world/server you control, and keep backups.
- **Offline mode is not authentication.** LAN worlds and offline servers trust
  the username the client sends, so anyone can claim to be `BlockSmith` or an
  allowlisted player. Use a private world, a server whitelist, and the
  `chat.allowlist`/`chat.ops` settings. Never expose the offline dev server to
  the internet.
- **Protected regions** reject builds that overlap them. The bot's own build
  footprint is checked before execution.
- **Limits** cap plan size, total blocks, commands per build, build time and
  concurrent sessions. A per-player hourly block quota is enforced.
- **Audit log** (`safety.auditLogFile`, default `.blocksmith/audit.jsonl`)
  records designs, builds, undo, stop and failures as JSONL.
- **The LLM never emits commands.** Commands come only from the compiler's
  fixed templates after validation.
- **Secrets** are read from environment variables or config; API keys are not
  included in chat messages.
- `!stop` aborts the current queue and the executor restores gamerules in its
  `finally` path.

## Testing and evaluation

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Unit tests cover the DSL and macros, block-state rotation/mirroring, greedy
merging and fill splitting, BOM/aliasing, SNBT inventory fixtures, material
reports, substitution/recipes/charging, safety, chat parsing and the LLM
pipeline.

### Integration test (real server)

The integration test connects to a live server, verifies the bot is OP, builds
a small hut, checks 24 sampled blocks and restores the original area through
the undo manager.

```bash
docker compose up -d --wait
pnpm integration
```

Options: `--host`, `--port`, `--username`, `--auth`, `--version`, `--keep`
(leave the hut in place for inspection) and `--no-color`. Environment fallbacks
are `BLOCKSMITH_TEST_HOST`, `BLOCKSMITH_TEST_PORT`, `BLOCKSMITH_TEST_USERNAME`
and `BLOCKSMITH_TEST_AUTH`.

The optional survival scenario covers the M7 acceptance path: it switches the
bot to survival, seeds the exact bill of materials with `/give`, verifies full
coverage, charges it with `/clear`, builds and undoes, then deliberately aborts
a second build and checks the refund inventory deltas:

```bash
pnpm integration -- --survival
```

This changes the bot's gamemode and inventory, so use it on the disposable dev
server rather than a world you care about. If the server is not reachable, or
the bot is not op, the test prints the command to fix it and exits non-zero.

### LLM evaluation harness

`eval/prompts.json` contains 30 prompts across houses, towers, bridges, walls,
bunkers, farms, fountains, ruins and miscellaneous structures. The harness
reports schema-valid rate, lint-clean rate, fallback usage, generation time and
block counts.

```bash
pnpm eval -- --mode template                 # deterministic templates, no model
pnpm eval -- --mode mock                     # exercises the full Architect pipeline
pnpm eval -- --mode llm --limit 5            # real configured provider chain
pnpm eval -- --mode llm --strict --min-valid 0.9 --min-lint 0.7
```

Results are written to `eval/results/` (gitignored). `--mode mock` returns
fixture plans from the templates, so it is a fast regression check of the
brief → component → validation → repair path.

Current baseline on the mock/template paths: 30/30 schema-valid and 30/30
lint-clean. Real-model numbers depend on the model and available hardware;
record them with the harness before tuning prompts.

## How it works

```
chat ─► parser/router ─► orchestrator ─► architect (LLM + repair)
                                            │
                                            ▼
                                  validated BuildPlan DSL
                                            │
                              voxelizer ─► voxel IR (BOM, lint, ASCII)
                                            │
                              compiler ─► phased /fill + /setblock
                                            │
                         executor ─► throttle, gamerules, forceload, verify
                                            │
                              Mineflayer bot.chat() ─► Minecraft server
```

- **Architect**: design brief → per-component generation → schema validation →
  palette/block checks → lint (enclosure, door reachability, floating blocks,
  attachment support) → repair. Falls back to deterministic templates.
- **Critic**: deterministic checks plus an optional LLM review.
- **Quartermaster**: BOM vs. inventory, substitutions, scale suggestions,
  partial builds, recipe/sourcing lookups and grounded advice.
- **Executor**: compiles to fill/setblock, splits oversized fills, paces
  commands, suppresses and restores command feedback, verifies samples, and
  snapshots for undo.

### Project layout

```
src/
  index.ts              CLI entry (bot, dry-run, model, inventory, info)
  app.ts                runtime wiring
  config/               YAML loading, env substitution, schema
  connection/           Mineflayer gateway, command round-trip, player info
  chat/                 parser and tellraw formatting
  orchestrator/         per-player state machine and build queue
  llm/                  Ollama, NVIDIA NIM, OpenAI-compatible, Anthropic, mock, chain
  agents/              architect, critic, quartermaster, router, templates
  dsl/                  Zod schema, validator, voxelizer, macros, rotation
  voxel/                IR, merge, BOM, ASCII, lint
  materials/            SNBT inventory, reports, substitutions, recipes, charge
  executor/             compiler, throttle, gamerules, undo, preview, verify
  safety/               allowlist, quotas, regions, audit
config/default.yaml     documented defaults
data/                   examples, block aliases, material sets, sourcing KB
test/                   unit tests, integration runner
eval/                   prompt set and evaluation harness
docker-compose.yml      offline-mode dev server
```

## Troubleshooting

| Symptom                                                   | Fix                                                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `I need to be OP to place blocks`                         | `/op <bot-username>`, or enable cheats in the LAN world.                                                             |
| `ECONNREFUSED` / `Timed out waiting for the bot to spawn` | Server is down, wrong host/port, or the LAN port changed. Check `docker compose ps` or the LAN chat message.         |
| Microsoft login fails                                     | The bot account must own Java Edition. Retry the device-code flow; check `connection.auth` and `username`.           |
| `No Ollama model matched`                                 | `ollama pull <model>` or change `llm.ollama.model`. Run `pnpm dev -- model`.                                         |
| Designs look generic                                      | The model was unavailable and templates were used. Start Ollama, pull a better model, and rerun `pnpm dev -- model`. |
| Server kicks the bot for spam                             | Lower `build.commandsPerSecond` (for example `5`).                                                                   |
| `Too many blocks in the specified area`                   | Lower `build.fillLimit` to the server's `/fill` cap and raise `build.maxCommandsPerBuild`.                           |
| Build appears at the wrong place                          | Use `!here`, `!at x y z`, or `!rotate`; the anchor is computed in front of the player.                               |
| Preview never appears                                     | Check the bot is op and the player is within server view distance; run `!preview` to redraw.                         |
| Config error about an unknown key                         | Compare with `config/default.yaml`; unknown keys are rejected on purpose.                                            |
| PowerShell parses `--origin 0,64,0` oddly                 | Quote it: `--origin "0,64,0"`.                                                                                       |
| Undo did not restore a chest/sign                         | Container contents, sign text and entities are not snapshotted. Restore from a backup.                               |

## Limitations and roadmap

- Java Edition only (no Bedrock protocol).
- Command-based building requires OP/cheats; physical placement with
  pathfinding is a stretch goal.
- Undo restores blocks, not block-entity data (chest contents, sign text) or
  entities.
- Terrain flattening clears the build volume. Use protected regions and
  backups on valuable worlds.
- Scale-down is an approximate redesign at a smaller size cap, not a
  geometric resampling of the original plan.
- The sourcing knowledge base and recipes target the configured Minecraft
  version (1.20.4 by default).
- Small local models may need the repair loop and often fall back to templates;
  use the eval harness to measure your model.

## License

MIT. See [LICENSE](LICENSE).

Built with [Mineflayer](https://github.com/PrismarineJS/mineflayer),
[minecraft-data](https://github.com/PrismarineJS/minecraft-data),
[Zod](https://zod.dev/), and [Ollama](https://ollama.com/).
