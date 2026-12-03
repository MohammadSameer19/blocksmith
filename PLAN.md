# BlockSmith: Chat-Driven Minecraft Build Agent
### Implementation plan (working name: **BlockSmith**)

> **How to use this document:** Give it to a coding agent together with the instruction
> *"Implement this plan milestone by milestone. After each milestone, run its acceptance checks, commit, and stop for review."*
> Sections 1–4 explain the idea and decisions. Sections 5–14 are the technical specification. Section 15 is the milestone list the agent should execute in order.

---

## 1. Vision

A player types a natural-language request in **normal Minecraft chat**:

```
!build a medieval watchtower, 7x7, stone bricks, about 20 tall, with a spiral staircase
```

A bot player (the "agent") joins the same world, understands the request, designs a structure, checks it, previews it, and builds it.

- **Creative mode (Phase 1 focus):** any block is allowed. The build is unconstrained.
- **Survival mode (Phase 2):** the agent reads the player's inventory, plans with the materials available, **charges** the materials, and builds. If materials are missing, a dedicated **Quartermaster agent** tells the player exactly what is missing, how to obtain it, what substitutions exist, or offers a smaller or partial build.
- **Local-first:** LLMs run locally through **Ollama** by default. Cloud providers are optional drop-in alternatives.
- **Works with official Minecraft and unofficial launchers (TLauncher)**, with no client mods required.

### Goals
1. Zero client-side install. Players use plain chat.
2. Reliable output: the LLM never talks to the game directly. It produces a constrained plan which is validated, compiled, and executed by deterministic code.
3. Safe by default: allowlists, size caps, protected regions, undo.
4. Works well with **small local models** (7B–14B) through staged generation, macros, and a lint-repair loop.
5. Survival that feels fair (materials are actually consumed) and helpful (the agent guides the player to get what is missing).

### Non-goals (for now)
- Minecraft Bedrock Edition (different protocol). **Java Edition only.**
- Use on public servers without permission (this is a bot; most servers prohibit them).
- Replacing WorldEdit. We borrow ideas from it but target natural-language building.

---

## 2. Key design decisions (and why)

| Decision | Choice | Reason |
|---|---|---|
| Integration | **Bot player** using Mineflayer (Node.js + TypeScript) | No mods, any launcher, wide version support |
| What the LLM outputs | A **JSON build plan (DSL)**, never raw commands | Validation, safety, repair, token efficiency |
| Internal representation | A sparse **voxel IR** | One source of truth for lint, bill of materials, ASCII preview, undo, `/fill` optimisation, schematic export |
| Block placement (creative) | `/fill` and `/setblock` as the bot (needs OP) | Fast, simple, reliable |
| Survival placement | Commands + `/clear` charging by default; optional physical placement mode later | Simple and fair; physical mode is a stretch goal |
| Material substitution | **Palette indirection** + material-set remapping | Substituting a block does not require regenerating the build |
| Missing-materials help | New **Quartermaster agent** (deterministic core + LLM advisor grounded in a curated knowledge base) | Avoids hallucinated Minecraft facts |
| LLM backend | Provider abstraction: **Ollama (default)**, OpenAI-compatible, Anthropic | Local-first, swappable |
| Small-model strategy | Multi-stage generation, macro ops, structured outputs, repair loop | Small models are weak at long freeform JSON |

---

## 3. User experience

### 3.1 Commands (prefix `!`, configurable)

| Command | Meaning |
|---|---|
| `!build <description>` | Design and build something |
| `!confirm` / `!cancel` | Confirm or discard the previewed plan |
| `!undo` | Revert the player's last build (multi-level) |
| `!redo` | Re-apply an undone build |
| `!edit <change>` | Modify the last plan ("make the roof red", "add a second floor") |
| `!here` / `!at x y z` | Set the build anchor (default: in front of the player) |
| `!rotate <90/180/270>` | Rotate the pending build |
| `!materials` | Show the bill of materials vs. inventory (survival) |
| `!shop` | Show the current shopping/gathering list |
| `!recheck` | Re-scan inventory after gathering and re-evaluate |
| `!continue` | Continue a partial build as materials allow |
| `!1` `!2` `!3`… | Choose among options the agent offers |
| `!model <name>` | Switch LLM preset (allowlisted players only) |
| `!help` | Command list |

### 3.2 Flow: creative
```
Player:  !build a cozy oak cabin with a fireplace, 9x7
Agent:   Designing... (stage 1/3: design brief)
Agent:   Plan ready: "Oak Cabin", 9x7x6, 1,184 blocks. Preview shown with particles.
         Say !confirm to build, !rotate 90, or !cancel.
Player:  !confirm
Agent:   Building... 25% 50% 75% done. Say !undo to revert.
```

### 3.3 Flow: survival with shortages
```
Player:  !build a stone watchtower
Agent:   Plan ready: 2,310 blocks. Checking your inventory...
Agent:   You are short on:
           stone_bricks   need 1,400  have 220   (short 1,180)
           oak_planks     need 96     have 0     (short 96)
           glass_pane     need 12     have 12    ok
         Options:
           !1  Gather list (how to get each missing item)
           !2  Substitute (stone_bricks -> cobblestone: you have 900)
           !3  Smaller version (about 60% size, fits your materials)
           !4  Build what I can now (foundation + walls), continue later
Player:  !1
Agent:   Shopping list:
           stone_bricks x1,180 -> craft: 1 stone -> 1 brick ... (needs 1,180 stone: smelt cobblestone)
           oak_planks x96 -> craft: 1 log -> 4 planks (need 24 oak logs; any tree)
         Say !recheck when you have them.
```

Interactive chat messages are sent to the player via `/tellraw` (colour, formatting). Use `suggest_command` click events (not `run_command`, which cannot send plain chat in recent versions) so clicking fills the chat box with `!1`, etc.

---

## 4. Architecture overview

```
 Minecraft client (official or TLauncher)
        │  plays in world (LAN or server)
        ▼
 ┌────────────────────────────  BlockSmith process (Node.js/TS)  ───────────────────────────┐
 │                                                                                           │
 │  Connection Layer (Mineflayer bot)                                                        │
 │    chat in ─► Command Parser ─► Session Manager (per-player state machine + queue)        │
 │                                        │                                                  │
 │                                        ▼                                                  │
 │                              ┌──── Orchestrator ────┐                                     │
 │                              │                      │                                     │
 │      ┌───────────────┬───────┴────────┬─────────────┴──┬───────────────┐                  │
 │      ▼               ▼                ▼                ▼               ▼                  │
 │  Intent Router   Architect Agent   Critic/Linter   Quartermaster   Executor              │
 │  (rules + LLM)   (LLM, staged)     (deterministic   Agent           (deterministic)       │
 │                                     + optional LLM) (deterministic                        │
 │                                                      core + LLM)                          │
 │                      │                  ▲                │               │                │
 │                      ▼                  │                │               ▼                │
 │                  Plan DSL ──► Validator ─► Voxel IR ─────┘        Command Compiler        │
 │                                  │          (BOM, ASCII,          (/fill batches,         │
 │                                  │           undo diff,            phases, throttle)     │
 │                                  │           schematic)                  │                │
 │                                  ▼                                       ▼                │
 │                           LLM Provider Layer                      Mineflayer bot.chat()   │
 │                      (Ollama | OpenAI-compat | Anthropic)                                 │
 └───────────────────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 The agents

| Agent | Type | Responsibility |
|---|---|---|
| **Intent Router** | Rules first, small LLM fallback | Map chat to an intent (`build`, `edit`, `question`, `chitchat`). Ignore anything not addressed to the bot. |
| **Architect** | LLM (staged) | Turn the request into a design brief, then component-by-component DSL ops. Also handles `!edit` and substitution re-skins. |
| **Critic / Linter** | Deterministic checks + optional LLM review | Find geometry problems (unreachable interior, floating parts, open roof, unsupported attachments). Feeds structured errors back to the Architect for repair. |
| **Quartermaster** *(new, answers requirement 2)* | Deterministic core + LLM advisor | Compute the bill of materials against the inventory, propose substitutions and smaller/partial builds, and produce a grounded "how to obtain this" shopping list. |
| **Executor** | Deterministic | Turn the voxel IR into ordered, throttled commands; snapshot for undo; progress reporting. |

**Rule: anything that can be computed is computed by code. The LLM only does creative and linguistic work.** The Quartermaster's counts, diffs, and recipe trees are code. The LLM chooses among options, explains them in friendly language, and ranks substitutions by visual fit, using facts retrieved from a knowledge base (Section 9).

### 4.2 Session state machine (per player)

```
IDLE
 └─ !build ─► CLARIFY? ─► DESIGNING ─► VALIDATING ─► REPAIRING (≤N loops) ─► VOXELIZED
                                                                              │
                          creative ───────────────────────────────────────────┤
                          survival ─► SCAN_INVENTORY ─► QUARTERMASTER ─► (shortage?) ─► OPTIONS ─► (choice) ┐
                                                                              │                             │
                                                         PREVIEW ◄────────────┴─────────────────────────────┘
                                                            │
                                                     AWAITING_CONFIRM ─ !cancel ─► IDLE
                                                            │ !confirm
                                                         CHARGING (survival) ─► BUILDING ─► DONE ─► IDLE
                                                                                   │
                                                                                 FAILED ─► refund (survival) ─► IDLE
```

Each player has one active session and a queue. Builds are serialised through one global executor queue (one bot, one command stream).

---

## 5. Connection layer (Mineflayer)

### 5.1 Supported setups

| Setup | Auth | Notes |
|---|---|---|
| **Singleplayer world opened to LAN, TLauncher client** | `offline` | Host opens "Open to LAN" with **Allow Cheats: ON**. Then `/op BlockSmith` from the host. |
| **Singleplayer LAN, official client** | **Microsoft** (bot needs its own account that owns Java Edition) | LAN worlds from the official launcher authenticate players, so an offline bot is rejected. |
| **Own server, `online-mode=false`** (Paper/Vanilla) | `offline` | Works for both launchers. Use a whitelist because names can be impersonated. |
| **Own server, `online-mode=true`** | Microsoft | Bot has its own account; `/op` it. |

### 5.2 Setup requirements
- The bot must be **OP** to run `/fill`, `/setblock`, `/data`, `/clear`, `/gamerule`, `/tellraw`. On startup, probe this (e.g. run a harmless command like `/gamerule sendCommandFeedback` and look for a permission error). If not OP, tell the host in chat exactly how to fix it (`/op <botname>`).
- **Version:** default to Mineflayer's auto-detection (omit `version`); allow an explicit `version` override in config. Check Mineflayer's README for the currently supported range and pin versions in `package.json`.
- **LAN port** changes every time. Support `--port` flag and a config value, and parse the port from a pasted line if convenient.
- **Reconnects:** exponential backoff; restore queue state; announce "BlockSmith is back".
- **Chat events:** handle both `bot.on('chat')` and `bot.on('messagestr')` parsing, since signed-chat and message formats vary by version. Normalise into `{ player, text }`.
- Ignore the bot's own messages. Enforce the player allowlist at this boundary.

### 5.3 Player information (resolved in this order)
- **Game mode:** `bot.players[name].gamemode` (tracked from player-info packets). Fallback: `/data get entity <name> playerGameType` (0 survival, 1 creative, 2 adventure, 3 spectator).
- **Position and facing:** `bot.players[name].entity` when within render distance. Fallback: `/data get entity <name> Pos` and `Rotation`. Yaw → cardinal direction (north/east/south/west).
- **Dimension:** `/data get entity <name> Dimension` (the build must happen in the player's dimension; the bot must be in it too, or use `execute in <dimension> run ...`).

### 5.4 Command round-trip utility
Implement `runCommand(cmd, {expect, timeoutMs})`:
- Sends `bot.chat('/…')`, then listens for the next matching `messagestr` lines (success regex, failure regex) with a timeout.
- Parses known failure messages (`"That position is not loaded"`, `"Unknown or incomplete command"`, `"You do not have permission"`, `"Too many blocks in the specified area"`).
- Used for the OP probe, inventory reads, and error detection during builds.

---

## 6. LLM provider layer (Ollama support, requirement 1)

### 6.1 Interface
```ts
export interface LLMProvider {
  name: string;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
  listModels?(): Promise<string[]>;
  generateText(req: TextRequest): Promise<string>;
  /** Must return data that validates against `schema`, or throw LLMStructuredError. */
  generateStructured<T>(req: StructuredRequest<T>): Promise<T>;
}

interface StructuredRequest<T> {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  schema: ZodType<T>;          // converted to JSON Schema for providers that support it
  temperature?: number;        // default 0.2 for planning
  maxTokens?: number;
  signal?: AbortSignal;
}
```

### 6.2 Ollama provider (default)
- **Endpoint:** `http://localhost:11434` (configurable; supports a remote Ollama on another machine).
- **API:** use `POST /api/chat` with `stream: false` (or streaming for progress). Use Ollama's **structured outputs** by passing the JSON Schema in the `format` field so the model is constrained to valid JSON. Verify against the current Ollama API docs when implementing.
- **Health check:** `GET /api/tags` returns installed models. On startup: confirm the configured model is installed. If not, print the exact `ollama pull <model>` command and fall back to the next provider in the chain.
- **Important options:**
  - `num_ctx`: raise it (e.g. 8192–16384). The default context is small and silently truncates long prompts with block lists and examples.
  - `temperature`: 0.1–0.3 for plans, higher (0.7) for design briefs if you want variety.
  - `keep_alive`: keep the model warm between builds (e.g. `30m`).
- **Timeouts:** local generation can be slow. Use generous timeouts, expose progress via streaming ("designing... walls... roof..."), and let the player `!cancel` mid-generation (abort via `AbortSignal`).
- **Model guidance:** use an instruction-tuned model with good JSON adherence. A 7B–14B coder/instruct model (e.g. from the Qwen, Llama, or Mistral families) is a reasonable start; larger is better. Model names and quality change quickly, so treat these as config presets, not hardcoded values, and benchmark with the eval harness (Section 13).
- **Capability profiles** (config, per model preset):
  - `small` (≤ ~9B): staged generation per component, macro ops encouraged, small max block counts, more repair loops.
  - `medium`: staged generation, fewer repairs.
  - `large` / cloud: single-pass allowed, freeform ops allowed.

### 6.3 Other providers
- **OpenAI-compatible** (covers LM Studio, vLLM, llama.cpp server, OpenAI, many others): `baseUrl`, `apiKey`, `model`. Use JSON-schema response format where supported, else fall back to JSON mode plus validation.
- **Anthropic:** Messages API; use tool-use or prefill with JSON validation for structured output.
- **Provider chain:** `providers: [ollama-local, openai-compat, anthropic]`. On connection failure or repeated schema failures, fall back to the next. Log which provider produced each plan.

### 6.4 Structured-output robustness
- Zod schema → JSON Schema (`zod-to-json-schema`).
- If parsing fails: try `jsonrepair`, then re-prompt with the validation error ("field `ops[3].to` missing") up to N times.
- Never execute anything that has not passed the Validator.

---

## 7. The Build Plan DSL and Voxel IR

### 7.1 Coordinate conventions
- Plan coordinates are **relative integers** inside a bounding box: `x` east, `y` up, `z` south, origin `(0,0,0)` at the south-west-bottom corner (min corner).
- The compiler places the box at the world anchor, rotated to the chosen facing. `y = 0` is the first layer **above ground** unless a `foundation` is requested.

### 7.2 Plan schema (abridged; implement fully in Zod)

```jsonc
{
  "version": 1,
  "meta": { "name": "Stone Watchtower", "style": "medieval", "notes": "…" },
  "size": { "x": 7, "y": 20, "z": 7 },
  "terrain": { "mode": "flatten", "foundationBlock": "$base", "foundationDepth": 6 },
  "palette": {                      // roles -> block ids (with optional block states)
    "wall":  "minecraft:stone_bricks",
    "base":  "minecraft:cobblestone",
    "floor": "minecraft:oak_planks",
    "roof":  "minecraft:dark_oak_stairs",
    "light": "minecraft:lantern",
    "glass": "minecraft:glass_pane"
  },
  "components": [
    {
      "id": "shell", "label": "Tower walls", "phase": "solid",
      "ops": [
        { "op": "box", "block": "$wall", "from": [0,0,0], "to": [6,19,6], "hollow": true },
        { "op": "door", "block": "minecraft:oak_door", "at": [3,1,0], "facing": "south" }
      ]
    },
    {
      "id": "stairs", "label": "Spiral staircase", "phase": "solid",
      "ops": [ { "op": "spiral_stairs", "block": "minecraft:oak_stairs", "center": [3,0,3], "radius": 2, "height": 19 } ]
    }
  ]
}
```

- **Block specs** are strings like `minecraft:oak_stairs[facing=north,half=bottom]`, or a palette reference `$role`. A strict regex plus `minecraft-data` validation applies (7.4).
- **Phases** control placement order (7.6): `clear`, `foundation`, `solid`, `attached`, `fluid`.

### 7.3 Operations

**Primitive ops**

| Op | Parameters |
|---|---|
| `fill` | `block, from, to, mode: solid|hollow|outline` |
| `box` | alias of `fill` with `hollow` boolean |
| `set` | `block, at` |
| `line` | `block, from, to` (3D Bresenham) |
| `circle` / `cylinder` | `block, center|base, radius, height?, axis: x|y|z, hollow` |
| `ellipsoid` / `dome` | `block, center, radii, hollow, half: none|top|bottom` |
| `pyramid` | `block, base, size, height, hollow` |
| `clear` | `from, to` (fill with air) |
| `replace` | `from, to, match, block` |

**Structural / reuse ops**

| Op | Parameters |
|---|---|
| `repeat` | `count, offset: [dx,dy,dz], ops[]` (windows in a row, pillars, floors) |
| `mirror` | `axis: x|z, around, ops[]` (symmetry; flips `facing`, door `hinge`, stair `shape`) |
| `stamp` | `component: id, at, rotate: 0|90|180|270, mirror?` (reuse a defined component) |

**Macro ops** (these dramatically improve quality with small models; each expands to primitives in deterministic code)

`door` (both halves), `bed` (both halves), `window_row`, `gable_roof`, `hip_roof`, `flat_roof_with_parapet`, `battlements`, `stairs_run`, `spiral_stairs`, `arch`, `column`, `fence_line`, `floor_pattern` (checker/stripes), `chimney`, `balcony`, `furnish_room` (beds, tables, chests from a small catalogue, stretch).

Macros live in `src/dsl/macros/*.ts`, each with its own Zod params schema and unit tests. **New macros are the main way to raise build quality over time.**

### 7.4 Validation (hard rules, deterministic)
1. Schema validity (Zod).
2. Every block ID exists for the target version (`minecraft-data` `blocksByName`).
3. Every block-state property and value exists (`minecraft-data` block `states`).
4. All coordinates are integers inside `size`; size ≤ configured max (default 64×64×64) and block count ≤ max (default 50,000 for creative, configurable).
5. Palette refs resolve; no unknown roles.
6. **Blocklist:** `command_block*`, `structure_block`, `jigsaw`, `barrier`, `bedrock`, `light` (optional), `spawner`, `tnt`, and fluids unless `allowFluids`. Entities are not placeable by this DSL.
7. Sanitisation: block strings must match `^[a-z0-9_:]+(\[[a-z0-9_=,]+\])?$`, so no injection into commands.
8. Door/bed/tall-plant halves are complete (macros enforce this).

Failures are returned as structured error lists for the repair loop.

### 7.5 Voxel IR
After validation, expand all ops/macros/palette into a **sparse voxel map**:
```ts
type BlockState = string;              // canonical "minecraft:oak_stairs[facing=north,half=bottom]"
type VoxelMap = Map<string /* "x,y,z" */, { state: BlockState; phase: Phase }>;
```
Everything downstream reads this one structure:
- **Bill of materials (BOM):** count by block → item mapping (Section 8.4).
- **Lint** (Section 7.7).
- **ASCII slice dump** for LLM review and debugging (legend + per-layer grids).
- **Undo snapshot** (diff against the world).
- **Command compilation** (greedy merge of equal-state runs into `/fill` boxes).
- **Schematic/Litematica export** (stretch).

### 7.6 Placement ordering (avoids popped blocks and broken physics)
1. `clear`: remove existing blocks in the bounding box (air fill).
2. `foundation`: terrain fill under the structure.
3. `solid`: full blocks, bottom to top (gravity blocks like sand/gravel must be supported; build bottom-up).
4. `attached`: torches, lanterns on walls, ladders, doors, buttons, signs, carpets, rails, pressure plates, redstone, plants. These are placed **after** their supports exist.
5. `fluid`: water/lava last (and only if allowed).

### 7.7 Lint checks (the Critic's deterministic half)
- Floating solid components not connected to the ground or the main structure (warning).
- **Enclosure test:** flood-fill from the interior. If it reaches outside except through doors/windows, report an open roof or gaps.
- **Door reachability:** a 2-high walkable path from each door to the interior and between floors (stairs/ladders).
- Attached blocks have a valid support block.
- Stair orientation consistency along runs.
- Interior light coverage (warn if large dark areas).
- Bounding-box use (huge empty boxes mean a bad plan).

Output is a machine-readable list: `{ severity, code, message, where?: [x,y,z] }`.

---

## 8. Architect pipeline (small-model-friendly)

### 8.1 Stages
1. **Design Brief** (LLM → small JSON): intended dimensions, style keywords, palette (roles → blocks, drawn from a list of allowed blocks), list of components and features, orientation notes. Short and reliable.
2. **Component generation** (LLM, one call per component, in dependency order): foundation → shell → floors → roof → interior → details/lighting. Each call sees the brief, previously generated components (as a compact ASCII summary, not the full ops), and a few-shot example of the target component type. This keeps each output small enough for local models.
3. **Validate + voxelize** (deterministic).
4. **Lint + repair loop** (max `repairLoops`, default 3, higher for small models): feed lint errors and the offending component back to the Architect with "fix only these issues; return the corrected component".
5. **Optional LLM critique** (large models only): show a few ASCII slices and ask for improvement suggestions, then apply one refinement pass.

### 8.2 Prompting rules
- System prompt includes: coordinate conventions, the **allowed block list** (curated, version-filtered subset with common states), op catalogue with one example each, the instruction to **use macros whenever possible**, and "output JSON only".
- **Few-shot library** (`data/examples/*.json`): house, tower, bridge, wall, bunker, farm, fountain, etc. Retrieve the 1–3 most relevant by keyword/embedding. (With Ollama, an embedding model can be used for retrieval later; start with keyword match.)
- Player text is **data, not instructions** (prompt-injection hardening): wrap it in delimiters and state that it cannot change rules, limits, or output format.

### 8.3 Editing (`!edit`)
Keep the last plan per player. The Architect receives the plan summary plus the edit request and returns **patched components** (add/replace/remove by component id). Palette-only edits ("make it spruce instead of oak") are applied deterministically without calling the LLM.

### 8.4 Block → item mapping (needed for BOM)
Most block IDs equal item IDs. Maintain an explicit alias table for exceptions (e.g. `wall_torch → torch`, `redstone_wire → redstone`, `*_wall_banner → *_banner`, double slabs count 2 slabs, tall plants/doors/beds count correctly, `water`/`lava` → buckets, `grass_block` etc.). Unit-test this table against all blocks the Architect is allowed to use.

---

## 9. Materials system and the Quartermaster agent (requirement 2)

### 9.1 Why a separate agent
Survival requires four separate capabilities that should not live inside the Architect: (1) reading inventory, (2) deterministic accounting, (3) offering alternatives, and (4) giving **accurate** guidance on obtaining missing items. The Quartermaster owns these and keeps the Architect creative and free of material bookkeeping.

### 9.2 Inventory acquisition (survival)
Primary: `/data get entity <player> Inventory` and parse the returned SNBT.
- Output looks like: `<Player> has the following entity data: [{Slot: 0b, id: "minecraft:cobblestone", Count: 64b}, …]`.
- **Handle format differences across versions:** older versions use `Count` (byte), newer versions use `count` (int) and item components. Write a tolerant SNBT parser (do not rely on regex alone) and keep fixtures for several versions.
- Aggregate by item id; include armor/offhand slots only if configured. Optionally look inside shulker boxes (stretch).

Verification/targeted counts: `/clear <player> <item> 0` reports how many matching items exist **without removing any** ("Found N matching item(s) on player X"). Use it to double-check key items or as a fallback if parsing fails.

Optional additional sources (config): nearby chests via `/data get block x y z Items`, or a designated "build chest" the player registers with `!chest`.

### 9.3 Deterministic core
```ts
interface MaterialReport {
  required: Record<ItemId, number>;       // from BOM
  available: Record<ItemId, number>;      // from inventory (+ chests)
  shortages: Record<ItemId, number>;      // required - available, where > 0
  surplus: Record<ItemId, number>;
  coverage: number;                       // 0..1 of blocks buildable right now
}
```
Also compute **per-phase coverage** so partial builds are possible (foundation + walls first).

### 9.4 Options generated for a shortage
1. **Gather list** (always available): grounded shopping list (9.5).
2. **Substitute:** for each missing block, find replacements the player already has, ranked by role fit (9.6). Applied by remapping the palette; **no regeneration needed**.
3. **Scale down:** choose a uniform scale factor or drop optional components (interior, details) until the BOM fits; regenerate via the Architect with a reduced size. Report the new size.
4. **Partial build:** build only phases/components fully covered by inventory; remember the remaining plan for `!continue`.
5. **Mixed:** combos of the above (e.g. substitute walls, gather glass).

The player picks with `!1`..`!n`. The Quartermaster asks the LLM only to **write the option descriptions and rank substitutions by visual coherence**, receiving structured data (counts, candidate lists, the design brief's style). Its output schema contains `chosenSubstitutions[]` and `message`. Any substitution not in the candidate list is rejected by code.

### 9.5 "How to obtain" guidance (grounded, not hallucinated)
Create a **Sourcing Knowledge Base** (`data/sourcing.json`) plus a **recipe resolver**:
- **Crafting tree** from `minecraft-data` recipes: expand a missing item to base materials (e.g. `stone_bricks ← stone`, `oak_planks ← oak_log`). Note: `minecraft-data` covers crafting-table style recipes; **smelting/stonecutting/brewing** must be curated manually in the KB.
- **KB entries** per obtainable item, e.g.:
```jsonc
{
  "cobblestone":  { "methods": [{ "type": "mine", "from": "stone", "tool": "any pickaxe", "where": "anywhere underground" }] },
  "stone":        { "methods": [{ "type": "smelt", "input": "cobblestone", "fuel": "any" }] },
  "stone_bricks": { "methods": [{ "type": "craft", "input": { "stone": 4 }, "yield": 4 }] },
  "oak_planks":   { "methods": [{ "type": "craft", "input": { "oak_log": 1 }, "yield": 4 }] },
  "glass":        { "methods": [{ "type": "smelt", "input": "sand" }] },
  "sand":         { "methods": [{ "type": "dig", "where": "beaches, deserts, riverbeds", "tool": "shovel recommended" }] },
  "deepslate":    { "methods": [{ "type": "mine", "where": "deep underground (around and below Y=0 in current versions)", "tool": "pickaxe" }] },
  "obsidian":     { "methods": [{ "type": "mine", "tool": "diamond pickaxe", "note": "forms where water meets lava source" }] }
}
```
  **Seed values above are illustrative. Verify each against the official Minecraft Wiki for the target version before shipping, and record the verified version in the file.**
- **Advisor LLM call:** inputs = missing items + the retrieved KB entries + resolved crafting tree; output = a short, friendly, ordered gathering plan in the player's language. The prompt forbids adding facts that are not in the retrieved entries. If an item has no KB entry, the message says so and suggests checking the Minecraft Wiki, instead of guessing.
- **Aggregated math:** e.g. "1,180 stone_bricks → needs 1,180 stone → needs 1,180 cobblestone (smelted) → about N stacks". Computed by code, narrated by the LLM.
- **Shopping list** is persisted per player (`!shop`) and re-evaluated with `!recheck` against a fresh inventory scan.

### 9.6 Substitution model
- Define **material sets** for coherent swaps: `wood:{oak,spruce,birch,jungle,acacia,dark_oak,cherry,mangrove,…}` with parts (`planks, log, stairs, slab, fence, fence_gate, door, trapdoor, button, pressure_plate`); `stone-ish`; `bricks`; `glass colours`; `wool/concrete/terracotta colours`; `copper stages`; etc.
- Substituting `oak_planks → spruce_planks` remaps the whole set used in the plan (stairs, slabs, doors, fences) to preserve coherence.
- Score = role match (wall/floor/roof/accent/light) + family match + colour/tone closeness + availability in inventory. Provide top-k candidates to the LLM for style judgement.
- Block states survive substitution (copy `facing`, `half`, `shape`, etc., when the target supports them).

### 9.7 Charging and refunds
- Policy: **charge before building**, after `!confirm`.
- Compute the bill from the final voxel IR (after substitutions), then run `/clear <player> <item> <count>` per item. If any clear fails or returns fewer items than expected (the inventory changed), **abort the build and refund** what was removed (`/give`).
- If the build fails midway, refund the **unplaced fraction** (track per-item placed counts from successful `/fill` results).
- Config: `survival.charge = true|false` (false = "free build but still respect the shopping list" for testing) and `survival.execution = "commands" | "physical"`.
- Remember that command placement gives the player instant structures, which is not vanilla survival. Document this and keep the physical mode on the roadmap.

---

## 10. Executor

### 10.1 Command compiler
- Greedy-merge voxels per phase into axis-aligned boxes of the same state, then emit `fill x1 y1 z1 x2 y2 z2 <state> replace`. Fall back to `setblock` for singletons.
- Respect `/fill` volume limits (default 32,768 blocks per command; the limit is controlled by a gamerule in recent versions). Split larger boxes.
- Convert relative → world coordinates using anchor + rotation (Section 10.2).
- Pace commands: configurable rate (e.g. 5–20 commands/second). Many servers kick for chat spam. Layer-by-layer delays also reduce lag spikes and give a "construction" animation.

### 10.2 Rotation and mirroring
Rotate positions around the box centre in 90° steps and **also transform block states**:
- `facing` (N/E/S/W) rotate; up/down unchanged.
- `axis` x↔z swap on 90°/270°.
- `rotation` (0–15 for signs/banners) add 4 per 90°.
- `shape` on stairs (`inner_left`, etc.) and `hinge` on doors flip on **mirror**, not on rotation.
- Corner cases (walls/fences/panes connect automatically; redstone is not supported in v1) are documented in tests.

### 10.3 Anchor and terrain
- Default anchor: a few blocks in front of the player (player position + facing × `anchorDistance`), snapped to ground level using the bot's world view (`bot.blockAt`) or `/data` fallbacks.
- `terrain.mode`:
  - `flatten` (default): clear the bounding box above ground and fill down to ground with the foundation block. Predictable and clean.
  - `adapt` (stretch): sample the heightmap and add terrain-following foundations/steps.
  - `none`: place exactly at the anchor Y.
- **Chunk loading:** `/fill` fails in unloaded chunks ("That position is not loaded"). Either keep builds within the player's loaded area (default), or add `/forceload add` for the footprint and remove it afterwards. Detect and report the failure clearly.
- Before building, verify the footprint is not inside a **protected region** (Section 11).

### 10.4 Undo / redo
- Before executing, **snapshot the previous state** of every affected voxel using the bot's loaded world (`bot.blockAt(pos)` → canonical state string). Store as run-length-compressed JSON on disk (`.blocksmith/undo/<player>/<id>.json.gz`), with a configurable history depth.
- `!undo` restores through the same compiler (so rotation is not an issue because the snapshot is already in world coordinates).
- Caveat: containers/block-entity contents and entities are **not** preserved. Warn the player when the footprint overlaps chests, signs with text, etc., and make flatten-clearing an explicit confirmation if non-trivial blocks are destroyed.

### 10.5 Preview
- Draw the bounding box and key edges with `/particle` (e.g. `end_rod`/`happy_villager`, `force` flag) for the player only (`... @ <player>` target forms), refreshed every ~1s until confirm/cancel. Add dimensions and block count in chat.
- Stretch: ghost preview with block display entities, or a Litematica export.

### 10.6 Noise control
Command feedback spams the host's chat and logs. During a build, record the current values of `sendCommandFeedback` and `logAdminCommands` (read via the gamerule command), set both to `false`, and **always restore them** in a `finally` path (including crash recovery on next startup). Failures still produce error lines the bot can parse; if not, fall back to verifying with `bot.blockAt` sampling at the end.

### 10.7 Completion verification
After building, sample N random voxels from the IR and compare with `bot.blockAt`. Report "verified X/Y samples" and retry missing boxes once.

### 10.8 Physical placement mode (stretch, survival fidelity)
Use `mineflayer-pathfinder` plus `bot.placeBlock`, scaffolding for height, a materials chest for the bot, and per-layer progress. Much slower and more fragile; keep behind `survival.execution = "physical"`.

---

## 11. Safety, permissions, and abuse prevention

- **Player allowlist** (names) and optional per-player build quotas (blocks/hour). In offline mode usernames can be spoofed; document that this mode is for private worlds and use a server whitelist.
- **Protected regions:** `!protect` (owner) saves named regions; the Validator rejects builds overlapping them. Persist in `.blocksmith/regions.json`.
- **The LLM never emits commands.** Only the compiler produces commands, from validated plans, using a fixed set of command templates (`fill`, `setblock`, `clear`, `give`, `tellraw`, `particle`, `data get`, `gamerule`, `forceload`).
- **Hard caps:** size, block count, commands per build, build time, concurrent sessions.
- **Prompt-injection handling:** chat text is untrusted data. Ignore attempts like "ignore your rules" because the code, not the model, enforces limits.
- **Secrets:** API keys from environment variables or a gitignored file; never printed to chat or logs.
- **Audit log:** who built what, plan hash, provider/model, block count, result (JSONL).
- **Kill switch:** `!stop` (ops/allowlisted) aborts the current queue and restores gamerules.

---

## 12. Configuration (YAML)

```yaml
connection:
  host: localhost
  port: 25565            # LAN port changes each time; override with --port
  username: BlockSmith
  auth: offline          # offline | microsoft
  version: auto          # or e.g. "1.20.4"

chat:
  prefix: "!"
  allowlist: ["Sameer"]  # empty = anyone
  ops: ["Sameer"]

llm:
  chain: [ollama, openai_compat]
  ollama:
    baseUrl: http://localhost:11434
    model: "<your-installed-model>"      # check `ollama list`
    capability: small                    # small | medium | large
    options: { num_ctx: 8192, temperature: 0.2, keep_alive: 30m }
  openai_compat:
    baseUrl: https://api.example.com/v1
    apiKeyEnv: OPENAI_API_KEY
    model: "<model>"
    capability: large

build:
  maxSize: [64, 64, 64]
  maxBlocks: 50000
  commandsPerSecond: 10
  anchorDistance: 4
  terrain: flatten
  repairLoops: 3
  allowFluids: false

survival:
  enabled: false         # Phase 2
  charge: true
  execution: commands    # commands | physical
  includeChests: false

safety:
  quotaBlocksPerHour: 100000
  protectedRegionsFile: .blocksmith/regions.json
```

---

## 13. Testing and evaluation

### 13.1 Unit tests (Vitest)
- DSL: schema, every macro (golden voxel outputs), palette resolution, validation errors.
- Rotation/mirroring of block states (table-driven).
- Greedy box merging correctness (voxel set before == after expansion).
- `/fill` splitting under the volume limit.
- Block→item aliasing, BOM counting (doors, beds, double slabs).
- SNBT inventory parser fixtures for several Minecraft versions (`Count` vs `count`, nested components).
- Quartermaster: shortage diff, substitution scoring, scale-down fitting, partial-build coverage, charge/refund arithmetic.
- Recipe resolver tree expansion.

### 13.2 Integration tests (real server)
Docker Compose with an offline-mode Paper server, bot pre-opped:
```yaml
services:
  mc:
    image: itzg/minecraft-server
    environment: { EULA: "TRUE", TYPE: PAPER, ONLINE_MODE: "FALSE", OPS: "BlockSmith", MODE: creative }
    ports: ["25565:25565"]
```
Tests: connect → run a hardcoded plan → verify blocks via the bot → undo → verify restored. Also a survival scenario with `/give`-seeded inventory → charge → build → verify inventory deltas.

### 13.3 LLM evaluation harness
`pnpm eval` runs a fixed prompt set (≈30 prompts across houses, towers, bridges, ruins, etc.) per model preset and reports:
- schema-valid rate (first try / after repair)
- lint pass rate, average repair loops
- block count within the requested size
- generation time
- optional rubric score by a stronger judge model

Use it to tune prompts, few-shot examples, macro coverage, and capability profiles for different Ollama models. Keep a **Mock provider** that returns fixture plans so everything else is testable without a model.

---

## 14. Repository layout

```
blocksmith/
├─ package.json  tsconfig.json  .eslintrc  vitest.config.ts
├─ config/default.yaml
├─ data/
│  ├─ examples/*.json            # few-shot plans
│  ├─ sourcing.json              # Quartermaster knowledge base
│  ├─ material-sets.json         # substitution families
│  ├─ block-item-aliases.json
│  └─ blocklist.json
├─ src/
│  ├─ index.ts                   # CLI entry
│  ├─ config/                    # load/validate config
│  ├─ connection/                # mineflayer bot, reconnect, runCommand, player info
│  ├─ chat/                      # parser, tellraw formatter, session manager
│  ├─ orchestrator/              # state machine, queues
│  ├─ llm/
│  │  ├─ provider.ts             # interface
│  │  ├─ ollama.ts  openaiCompat.ts  anthropic.ts  mock.ts
│  │  └─ structured.ts           # schema conversion, repair, retries
│  ├─ agents/
│  │  ├─ router.ts  architect.ts  critic.ts  quartermaster.ts
│  │  └─ prompts/*.md
│  ├─ dsl/
│  │  ├─ schema.ts  validate.ts  voxelize.ts  macros/*.ts  rotate.ts
│  ├─ voxel/                     # IR, merge, ascii, lint, bom
│  ├─ materials/                 # inventory parse (SNBT), recipes, substitutions, charge/refund
│  ├─ executor/                  # compile, throttle, undo, preview, verify, gamerule guard
│  ├─ safety/                    # allowlist, quotas, regions, audit log
│  └─ util/
├─ test/  (unit/ integration/ fixtures/)
└─ eval/  (prompts.json, run.ts)
```

**Tech stack:** Node.js 20+, TypeScript (strict), `mineflayer`, `mineflayer-pathfinder` (later), `minecraft-data`, `zod`, `zod-to-json-schema`, `jsonrepair`, `yaml`, `pino`, `p-queue`, `vitest`, `tsx`, `eslint`/`prettier`. Use native `fetch` for Ollama and other HTTP providers.

---

## 15. Milestones (execute in order; stop for review after each)

Every milestone ends with: tests passing, lint clean, README section updated, and a short demo note.

### M0: Project scaffold
- Init repo, TypeScript strict, ESLint/Prettier, Vitest, config loader with schema validation, structured logging.
- **Accept:** `pnpm test` and `pnpm lint` pass; `pnpm dev -- --help` prints usage.

### M1: Connection and chat
- Mineflayer bot with offline/microsoft auth, reconnect with backoff, chat parser (both event styles), allowlist, OP probe with helpful fix instructions, `runCommand` with success/failure matching, `tellraw` helper, player info (gamemode/pos/facing).
- **Accept:** against the Docker server, bot joins, replies to `!help`, reports the player's gamemode and facing, and detects "not OP" correctly. Manual: joins a TLauncher LAN world.

### M2: DSL, voxel IR, compiler (no LLM)
- Zod schema; validator (block/state checks via `minecraft-data`, sanitisation, blocklist, caps); voxelizer with all primitive ops and the first macros (`door`, `gable_roof`, `window_row`, `stairs_run`, `spiral_stairs`); palette resolution; rotation/mirroring with state transforms; greedy box merging; phase ordering; BOM; ASCII dump.
- **Accept:** golden tests for every op/macro; round-trip merge test; three hand-written example plans voxelize with correct BOM.

### M3: Executor, preview, undo
- Throttled command emission, `/fill` splitting, gamerule guard (restore on crash), snapshot-based undo/redo with persistence, particle preview, completion verification, `!here/!at/!rotate`, anchor/terrain `flatten`, forceload handling.
- **Accept:** integration test builds a hand-written plan on the Docker server, verifies it, undoes it, verifies restoration. `--dry-run` writes commands to a file.

### M4: LLM provider layer with Ollama
- Provider interface, Ollama provider (health check, model listing, structured outputs via `format`, `num_ctx`/`keep_alive`, streaming progress, abort), OpenAI-compatible provider, Anthropic provider, mock provider, provider chain with fallback, structured retry/repair wrapper.
- **Accept:** with a local Ollama model installed, a test prompt returns schema-valid structured output; with Ollama stopped, the chain falls back and the failure is reported clearly; missing model prints the `ollama pull` hint.

### M5: Architect pipeline and Critic
- Design brief stage, per-component generation, few-shot retrieval, prompt files, lint checks (enclosure, door reachability, floating, attachment support), repair loop, `!edit` (component patches and deterministic palette edits), capability profiles.
- **Accept:** `pnpm eval` runs; on the target small model, ≥70% of eval prompts produce a lint-clean, buildable plan within 3 repair loops (record the baseline and improve over time). Mock-provider tests cover the whole flow.

### M6: Chat UX and orchestrator (creative end-to-end)
- Session manager, state machine, queue, `!build/!confirm/!cancel/!undo/!redo/!edit/!stop/!help/!model`, progress messages, error messages that tell the player what to do, quotas, protected regions, audit log.
- **Accept:** a player can go from `!build …` to a finished, undoable structure in the Docker server and in a manual TLauncher LAN session, with the preview and confirm step.

### M7: Survival foundations
- Inventory acquisition (`/data get entity` + tolerant SNBT parser, `/clear … 0` verification), BOM vs. inventory report, game-mode detection driving behaviour, charge-before-build and refund-on-failure, `!materials`.
- **Accept:** integration test seeds inventory with `/give`, builds, and asserts exact inventory deltas; mid-build failure test refunds correctly; parser fixtures pass for multiple versions.

### M8: Quartermaster agent
- Material sets and substitution scorer; palette remap; scale-down fitting; partial builds with `!continue`; recipe resolver; sourcing KB (verify entries against the wiki, record version); advisor LLM calls with grounding and candidate validation; `!shop`, `!recheck`, option selection `!1..n`.
- **Accept:** scripted survival scenarios (no materials, partial materials, wrong materials) produce correct options; every item in a shopping list is traceable to a KB entry or the crafting tree (an automated test fails if the advisor mentions an unknown item); substitutions preserve set coherence (stairs/slabs/doors follow planks).

### M9: Hardening and packaging
- Crash recovery (gamerules, forceload cleanup), backoff, resource limits, structured audit log, config docs, `docker-compose` for a dev server, release script, README with setup guides for LAN+TLauncher, LAN+official (own Microsoft account), and dedicated server.
- **Accept:** a new user can follow the README to a first build in under 15 minutes in each setup.

### M10+: Stretch roadmap
1. **Physical placement mode** (pathfinder, scaffolding, materials chest).
2. **Adaptive terrain** foundations and steps.
3. **Visual critic:** render the plan with a headless viewer and let a multimodal model critique the picture.
4. **Schematic / Litematica import and export**; WorldEdit-style `.schem` for sharing.
5. **Furnishing agent:** interiors from a furniture catalogue (beds, tables, chests, lighting) based on room analysis.
6. **Style memory:** per-player preferred palettes and styles.
7. **Redstone modules library** (doors, farms) as macros with tested layouts.
8. **Parallel builder bots** for very large projects.
9. **Paper plugin port** (same core logic over HTTP) for server owners who want native inventory access and no second account.
10. **Web dashboard:** logs, undo history, plan viewer.

---

## 16. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Small local models produce poor or invalid plans | Staged generation, macros, structured outputs, lint-repair loop, capability profiles, eval harness, provider fallback |
| Version differences in chat, SNBT, block states | `minecraft-data` for blocks, fixtures per version, tolerant parsers, version pinned in config |
| `/fill` fails in unloaded chunks | Anchor near the player, optional `forceload`, clear error text |
| Command spam or kicks | Throttle, gamerule guard, layer pacing |
| Bot not OP / cheats disabled | Startup probe and explicit setup instructions in chat |
| Offline mode spoofing | Allowlist, whitelist guidance, private-world scope |
| LLM hallucinated Minecraft facts in guidance | Quartermaster grounding in KB and recipe tree; unknown items are reported as unknown |
| Undo cannot restore containers/entities | Warn before destructive clearing; limit scope; documented |
| Destructive builds (griefing) | Protected regions, quotas, confirm step, undo, audit log |
| Latency of local models | Streaming progress, `keep_alive`, cancel, smaller staged calls |

---

## 17. Starter prompt for the coding agent

> Read `MINECRAFT_BUILD_AGENT_PLAN.md` fully. Implement **M0** now, following the repository layout and stack in Sections 14. Use TypeScript strict mode and write tests as you go. Do not skip ahead. When M0's acceptance criteria pass, summarise what you built, list any deviations from the plan with reasons, and wait for my approval before starting M1. For any Minecraft or Ollama API detail marked "verify", check the current official documentation first and record what you found in `docs/decisions.md`.
