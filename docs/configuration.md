# Configuration reference

BlockSmith reads a single YAML file. The default is `config/default.yaml`;
override it with `--config <path>` or `BLOCKSMITH_CONFIG`:

```bash
pnpm dev -- --config config/my-server.yaml
BLOCKSMITH_CONFIG=config/my-server.yaml pnpm dev
```

Values are validated with Zod. Unknown keys are rejected, so typos fail loudly
instead of being silently ignored. Missing keys fall back to the defaults
listed below.

## Environment substitution

Any string value can reference environment variables:

```yaml
connection:
  host: ${MC_HOST:-localhost}
  port: ${MC_PORT:-25565}
llm:
  openai_compat:
    apiKey: ${OPENAI_API_KEY}
```

- `${VAR}` requires `VAR` to be set.
- `${VAR:-fallback}` uses `fallback` when `VAR` is unset or empty.
- Substitution works recursively in nested maps and arrays.

API keys should normally come from the environment or a gitignored file, not
from a committed config. `--config` values are merged over the file, then over
the defaults, and finally validated.

## `connection`

| Key                    | Type                     | Default      | Description                                                                               |
| ---------------------- | ------------------------ | ------------ | ----------------------------------------------------------------------------------------- |
| `host`                 | string                   | `localhost`  | Server hostname or IP.                                                                    |
| `port`                 | integer 1–65535          | `25565`      | Server port. LAN worlds use a random port each time.                                      |
| `username`             | string                   | `BlockSmith` | Bot player name. For Microsoft auth outside ViaProxy use the bot account email/name. |
| `auth`                 | `offline` \| `microsoft` | `offline`    | Offline for LAN/offline servers; Microsoft for licensed online-mode servers.              |
| `version`              | string                   | `auto`       | Upstream Java server version. Quote numeric releases such as `'26.2'`. Auto requires Java status replies. |
| `transport` | enum | `direct` | Choose `viaproxy` for local translation or `viabackwards` for a server that already translates. |
| `proxyPort` | integer 1–65535 | `25568` | Localhost-only ViaProxy listener. Keep `port` set to the game server port. |
| `proxyAccount` | nonnegative integer | `0` | ViaProxy Microsoft account index, starting at 0. |
| `reconnect`            | boolean                  | `true`       | Reconnect with backoff after a disconnect.                                                |
| `reconnectBaseDelayMs` | integer                  | `1000`       | First reconnect delay.                                                                    |
| `reconnectMaxDelayMs`  | integer                  | `60000`      | Maximum backoff delay.                                                                    |

Microsoft auth uses a device-code flow on first login and caches tokens. The
bot account must own Minecraft Java Edition. With local ViaProxy, add it
using `pnpm run compat account` before launching. Only the loopback hop
uses an offline bot login. ViaProxy handles Microsoft authentication upstream.

For 26.2, 26.3, 26.4 and 26.4.1, set `minecraft.version: '26.1'` in
translated profiles for offline plan validation. Connected CLI commands
select the client registry automatically. The local proxy requires a
trusted computer and Java 21+. See the [setup guide](../README.md#java-compatibility).

## `chat`

| Key                  | Type     | Default  | Description                                                |
| -------------------- | -------- | -------- | ---------------------------------------------------------- |
| `prefix`             | string   | `!`      | Command prefix. Address the bot by name as an alternative. |
| `allowlist`          | string[] | `[]`     | Allowed player names. Empty means everyone.                |
| `ops`                | string[] | `[]`     | Players allowed to `!stop` and manage protected regions.   |
| `confirmTimeoutMs`   | integer  | `600000` | How long a preview waits for `!confirm` before expiring.   |
| `progressIntervalMs` | integer  | `2500`   | Minimum interval between build progress messages.          |
| `maxMessageLength`   | integer  | `250`    | Chat message chunk length for tellraw output.              |

In offline mode usernames can be spoofed. Keep the server private or use a
server-side whitelist; do not treat `allowlist` as authentication.

## `minecraft`

| Key       | Type   | Default  | Description                                                                               |
| --------- | ------ | -------- | ----------------------------------------------------------------------------------------- |
| `version` | string | `1.20.4` | Data version used for block/state/recipe validation. Keep it close to the server version. |

This is independent of `connection.version`: the connection version controls
the protocol, while `minecraft.version` controls the block and recipe data.

## `llm`

| Key                   | Type        | Default    | Description                                                                                       |
| --------------------- | ----------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `chain`               | array       | `[ollama]` | Ordered providers to try: `ollama`, `nvidia_nim`, `openai_compat`, `anthropic`, `mock`. Duplicates are ignored. |
| `nvidia_nim.*`        | object      | see below  | NVIDIA NIM provider settings. |
| `structuredRetries`   | integer 0–5 | `2`        | Retries when structured JSON is invalid.                                                          |
| `fallbackToTemplates` | boolean     | `true`     | Use deterministic templates when all providers fail.                                              |
| `ollama.*`            | object      | see below  | Local provider settings.                                                                          |
| `openai_compat.*`     | object      | see below  | OpenAI-compatible provider settings.                                                              |
| `anthropic.*`         | object      | see below  | Anthropic provider settings.                                                                      |

Providers are attempted in order. A provider that is unavailable is remembered
so repeated calls do not wait on it. When the whole chain fails, the architect
either uses a template or reports a clear error.

### `llm.ollama`

| Key           | Type                           | Default                  | Description                                      |
| ------------- | ------------------------------ | ------------------------ | ------------------------------------------------ |
| `baseUrl`     | URL                            | `http://localhost:11434` | Ollama server.                                   |
| `model`       | string                         | `qwen2.5-coder:7b`       | Model name as shown by `ollama list`.            |
| `capability`  | `small` \| `medium` \| `large` | `small`                  | Prompt profile hint.                             |
| `numCtx`      | integer                        | `8192`                   | Context window. Raise it if plans are truncated. |
| `temperature` | number 0–2                     | `0.2`                    | Sampling temperature.                            |
| `keepAlive`   | string                         | `30m`                    | How long Ollama keeps the model loaded.          |
| `timeoutMs`   | integer                        | `180000`                 | Per-request timeout.                             |

### `llm.nvidia_nim`

Use `chain: [nvidia_nim]` for NVIDIA only or `chain: [ollama, nvidia_nim]`
to send prompts to NVIDIA when local generation fails. The hosted service
uses the shell variable `NVIDIA_API_KEY`. BlockSmith does not load .env files.

```yaml
llm:
  chain: [nvidia_nim, ollama]
  nvidia_nim:
    baseUrl: https://integrate.api.nvidia.com/v1
    apiKeyEnv: NVIDIA_API_KEY
    model: nvidia/nemotron-3-ultra-550b-a55b
    maxTokens: 4096
    responseFormat: json_object
    capability: large
    temperature: 0.2
    timeoutMs: 120000
```

The model ID must match an entry in the endpoint's `/models` response.
`maxTokens` caps each completion. Smaller per-task limits still apply.
The preset disables thinking for Nemotron 3 Ultra to preserve those limits.
Choose `json_schema` only for models that support it. For a local NIM
endpoint, set `baseUrl` to the local API including `/v1` and use a separate
`apiKeyEnv` so the hosted key is never sent to that endpoint.

### `llm.openai_compat`

| Key              | Type                           | Default                     | Description                                                             |
| ---------------- | ------------------------------ | --------------------------- | ----------------------------------------------------------------------- |
| `baseUrl`        | URL                            | `https://api.openai.com/v1` | API base URL (OpenAI, OpenRouter, vLLM, LM Studio, etc.).               |
| `apiKeyEnv`      | string                         | `OPENAI_API_KEY`            | Environment variable consulted for the key.                             |
| `apiKey`         | string?                        | unset                       | Inline key override. Prefer the environment.                            |
| `model`          | string                         | `gpt-4o-mini`               | Model name.                                                             |
| `capability`     | enum                           | `large`                     | Prompt profile hint.                                                    |
| `temperature`    | number                         | `0.2`                       | Sampling temperature.                                                   |
| `timeoutMs`      | integer                        | `120000`                    | Per-request timeout.                                                    |
| `responseFormat` | `json_object` \| `json_schema` | `json_object`               | Structured-output mode. Use `json_schema` when the backend supports it. |

### `llm.anthropic`

| Key           | Type    | Default                     | Description                                 |
| ------------- | ------- | --------------------------- | ------------------------------------------- |
| `baseUrl`     | URL     | `https://api.anthropic.com` | API base URL.                               |
| `apiKeyEnv`   | string  | `ANTHROPIC_API_KEY`         | Environment variable consulted for the key. |
| `apiKey`      | string? | unset                       | Inline key override.                        |
| `model`       | string  | `claude-3-5-sonnet-latest`  | Model name.                                 |
| `capability`  | enum    | `large`                     | Prompt profile hint.                        |
| `maxTokens`   | integer | `4096`                      | Maximum response tokens.                    |
| `temperature` | number  | `0.2`                       | Sampling temperature.                       |
| `timeoutMs`   | integer | `120000`                    | Per-request timeout.                        |

## `build`

| Key                   | Type                           | Default      | Description                                                             |
| --------------------- | ------------------------------ | ------------ | ----------------------------------------------------------------------- |
| `maxSize`             | `[x,y,z]`                      | `[64,64,64]` | Maximum plan dimensions in blocks.                                      |
| `maxBlocks`           | integer                        | `50000`      | Maximum non-air blocks in a plan.                                       |
| `commandsPerSecond`   | number 0–100                   | `10`         | Command pacing. Lower it if the server kicks the bot for spam.          |
| `anchorDistance`      | integer 0–32                   | `4`          | Default distance in front of the player for `!here`/`!build`.           |
| `terrain`             | `flatten` \| `adapt` \| `none` | `flatten`    | Site preparation. `adapt` currently behaves like `flatten`.             |
| `repairLoops`         | integer 0–10                   | `3`          | Maximum architect repair iterations.                                    |
| `allowFluids`         | boolean                        | `false`      | Allow water/lava blocks; otherwise they are rejected by the blocklist.  |
| `fillLimit`           | integer                        | `32768`      | Maximum volume per `/fill`. Lower it if the server rejects large fills. |
| `verifySamples`       | integer                        | `48`         | Blocks sampled through the bot after a build. Set `0` to skip.          |
| `previewRefreshMs`    | integer                        | `1000`       | Particle preview refresh interval.                                      |
| `maxCommandsPerBuild` | integer                        | `4000`       | Hard cap on compiled + terrain commands.                                |
| `maxBuildTimeMs`      | integer                        | `900000`     | Hard wall-clock limit for a build.                                      |

`terrain: flatten` clears the build volume and places a foundation below it.
This can remove existing blocks; protect regions and back up valuable builds.
`terrain: none` trusts the site and skips those commands.

## `survival`

| Key              | Type                     | Default              | Description                                                    |
| ---------------- | ------------------------ | -------------------- | -------------------------------------------------------------- |
| `enabled`        | boolean                  | `false`              | Enable inventory scanning, charging and Quartermaster options. |
| `charge`         | boolean                  | `true`               | Remove required items with `/clear` before building.           |
| `execution`      | `commands` \| `physical` | `commands`           | `physical` is reserved for the pathfinding stretch goal.       |
| `includeChests`  | boolean                  | `false`              | Include nested shulker/container contents in inventory scans.  |
| `includeArmor`   | boolean                  | `false`              | Count equipped armor.                                          |
| `includeOffhand` | boolean                  | `false`              | Count the offhand slot.                                        |
| `sourcingFile`   | string                   | `data/sourcing.json` | Quartermaster knowledge base.                                  |

Survival mode only activates when the requesting player is not in creative or
spectator. The bot still needs OP; items are charged from the player's
inventory, not the bot's.

## `safety`

| Key                     | Type    | Default                    | Description                                  |
| ----------------------- | ------- | -------------------------- | -------------------------------------------- |
| `quotaBlocksPerHour`    | integer | `100000`                   | Per-player hourly block quota.               |
| `protectedRegionsFile`  | string  | `.blocksmith/regions.json` | Persisted protected regions.                 |
| `auditLogFile`          | string  | `.blocksmith/audit.jsonl`  | JSONL audit log.                             |
| `maxConcurrentSessions` | integer | `8`                        | Maximum simultaneous active sessions/builds. |

## `storage`

| Key         | Type         | Default       | Description                                                          |
| ----------- | ------------ | ------------- | -------------------------------------------------------------------- |
| `dir`       | string       | `.blocksmith` | State directory (undo snapshots, regions, audit, gamerule recovery). |
| `undoDepth` | integer 0–50 | `5`           | Number of undo snapshots kept per player. `0` disables undo storage. |

Snapshots are gzip-compressed run-length rows. They restore blocks only;
container contents, sign text and entities are not captured.

## `logging`

| Key      | Type                                                         | Default | Description                                                       |
| -------- | ------------------------------------------------------------ | ------- | ----------------------------------------------------------------- |
| `level`  | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal` | `info`  | Log level.                                                        |
| `pretty` | boolean                                                      | `true`  | Human-readable logs via `pino-pretty`; set `false` for JSON logs. |

CLI flags `--log-level` and `--no-pretty` override these values.

## Example configs

### LAN world with TLauncher

```yaml
connection:
  host: localhost
  port: 54321
  username: BlockSmith
  auth: offline
chat:
  allowlist: [Sameer]
  ops: [Sameer]
llm:
  chain: [ollama]
  ollama:
    model: qwen2.5-coder:7b
build:
  commandsPerSecond: 10
```

### Online-mode dedicated server

```yaml
connection:
  host: mc.example.com
  port: 25565
  username: bot@example.com
  auth: microsoft
  version: auto
minecraft:
  version: '1.20.4'
chat:
  allowlist: [Alice, Bob]
  ops: [Alice]
build:
  maxSize: [48, 48, 48]
  maxBlocks: 30000
safety:
  quotaBlocksPerHour: 50000
```

### Cloud provider fallback

```yaml
llm:
  chain: [ollama, openai_compat]
  fallbackToTemplates: true
  ollama:
    model: qwen2.5-coder:7b
  openai_compat:
    baseUrl: https://api.openai.com/v1
    model: gpt-4o-mini
    apiKeyEnv: OPENAI_API_KEY
```

### Survival on a private server

```yaml
connection:
  host: 192.168.1.20
  username: BlockSmith
  auth: offline
survival:
  enabled: true
  charge: true
  execution: commands
  includeChests: false
build:
  terrain: none # do not clear the player's existing builds
  allowFluids: false
```

## Config precedence

The interactive installer (`node setup.mjs`) writes a separate profile to
`.blocksmith/local.yaml`. Both `pnpm run play` and `pnpm run doctor` select it
explicitly. The wizard stores overrides of the built-in defaults, restricts
chat and administrative actions to the chosen player, and defaults to
`build.terrain: none`. Custom OpenAI-compatible endpoints use
`BLOCKSMITH_COMPAT_KEY`. An empty provider chain selects templates only.
Re-running the wizard backs up the old file before replacing it. Manual
changes are not merged.

1. Built-in defaults (`src/config/schema.ts`).
2. YAML file (`config/default.yaml` or `--config`/`BLOCKSMITH_CONFIG`).
3. Environment substitution in the YAML values.
4. CLI overrides (`--host`, `--port`, `--username`, `--auth`, `--version`,
   `--prefix`, `--log-level`, `--no-pretty`).

The merged result is validated as a whole. Invalid values produce a
`ConfigError` with the failing paths and no bot is started.
