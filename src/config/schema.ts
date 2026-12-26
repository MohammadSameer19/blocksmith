import { z } from 'zod';

const CapabilitySchema = z.enum(['small', 'medium', 'large']);

export const ConnectionConfigSchema = z.object({
  host: z.string().min(1).default('localhost'),
  port: z.number().int().min(1).max(65535).default(25565),
  username: z.string().min(1).default('BlockSmith'),
  auth: z.enum(['offline', 'microsoft']).default('offline'),
  version: z.string().default('auto'),
  transport: z.enum(['direct', 'viaproxy', 'viabackwards']).default('direct'),
  proxyPort: z.number().int().min(1).max(65535).default(25568),
  proxyAccount: z.number().int().min(0).default(0),
  reconnect: z.boolean().default(true),
  reconnectBaseDelayMs: z.number().int().positive().default(1_000),
  reconnectMaxDelayMs: z.number().int().positive().default(60_000),
});

export const ChatConfigSchema = z.object({
  prefix: z.string().min(1).default('!'),
  allowlist: z.array(z.string()).default([]),
  ops: z.array(z.string()).default([]),
  confirmTimeoutMs: z
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1000),
  progressIntervalMs: z.number().int().positive().default(2_500),
  maxMessageLength: z.number().int().positive().default(250),
});

export const MinecraftConfigSchema = z.object({
  version: z.string().default('1.20.4'),
});

export const OllamaConfigSchema = z.object({
  baseUrl: z.string().url().default('http://localhost:11434'),
  model: z.string().min(1).default('qwen2.5-coder:7b'),
  capability: CapabilitySchema.default('small'),
  numCtx: z.number().int().positive().default(8192),
  temperature: z.number().min(0).max(2).default(0.2),
  keepAlive: z.string().default('30m'),
  timeoutMs: z.number().int().positive().default(180_000),
});

export const OpenAiCompatConfigSchema = z.object({
  baseUrl: z.string().url().default('https://api.openai.com/v1'),
  apiKeyEnv: z.string().default('OPENAI_API_KEY'),
  apiKey: z.string().optional(),
  model: z.string().default('gpt-4o-mini'),
  capability: CapabilitySchema.default('large'),
  temperature: z.number().min(0).max(2).default(0.2),
  timeoutMs: z.number().int().positive().default(120_000),
  responseFormat: z.enum(['json_object', 'json_schema']).default('json_object'),
});

export const NvidiaNimConfigSchema = OpenAiCompatConfigSchema.extend({
  baseUrl: z.string().url().default('https://integrate.api.nvidia.com/v1'),
  apiKeyEnv: z.string().min(1).default('NVIDIA_API_KEY'),
  model: z.string().min(1).default('nvidia/nemotron-3-ultra-550b-a55b'),
  maxTokens: z.number().int().positive().default(4096),
});

export const AnthropicConfigSchema = z.object({
  baseUrl: z.string().url().default('https://api.anthropic.com'),
  apiKeyEnv: z.string().default('ANTHROPIC_API_KEY'),
  apiKey: z.string().optional(),
  model: z.string().default('claude-3-5-sonnet-latest'),
  capability: CapabilitySchema.default('large'),
  maxTokens: z.number().int().positive().default(4096),
  temperature: z.number().min(0).max(2).default(0.2),
  timeoutMs: z.number().int().positive().default(120_000),
});

export const LlmConfigSchema = z.object({
  chain: z
    .array(z.enum(['ollama', 'nvidia_nim', 'openai_compat', 'anthropic', 'mock']))
    .default(['ollama']),
  structuredRetries: z.number().int().min(0).max(5).default(2),
  fallbackToTemplates: z.boolean().default(true),
  ollama: OllamaConfigSchema,
  nvidia_nim: NvidiaNimConfigSchema.default({}),
  openai_compat: OpenAiCompatConfigSchema,
  anthropic: AnthropicConfigSchema,
});

export const BuildConfigSchema = z.object({
  maxSize: z
    .tuple([z.number().int().positive(), z.number().int().positive(), z.number().int().positive()])
    .default([64, 64, 64]),
  maxBlocks: z.number().int().positive().default(50_000),
  commandsPerSecond: z.number().positive().max(100).default(10),
  anchorDistance: z.number().int().min(0).max(32).default(4),
  terrain: z.enum(['flatten', 'adapt', 'none']).default('flatten'),
  repairLoops: z.number().int().min(0).max(10).default(3),
  allowFluids: z.boolean().default(false),
  fillLimit: z.number().int().positive().default(32_768),
  verifySamples: z.number().int().min(0).default(48),
  previewRefreshMs: z.number().int().positive().default(1_000),
  maxCommandsPerBuild: z.number().int().positive().default(4_000),
  maxBuildTimeMs: z
    .number()
    .int()
    .positive()
    .default(15 * 60 * 1000),
});

export const SurvivalConfigSchema = z.object({
  enabled: z.boolean().default(false),
  charge: z.boolean().default(true),
  execution: z.enum(['commands', 'physical']).default('commands'),
  includeChests: z.boolean().default(false),
  includeArmor: z.boolean().default(false),
  includeOffhand: z.boolean().default(false),
  sourcingFile: z.string().default('data/sourcing.json'),
});

export const SafetyConfigSchema = z.object({
  quotaBlocksPerHour: z.number().int().positive().default(100_000),
  protectedRegionsFile: z.string().default('.blocksmith/regions.json'),
  auditLogFile: z.string().default('.blocksmith/audit.jsonl'),
  maxConcurrentSessions: z.number().int().positive().default(8),
});

export const StorageConfigSchema = z.object({
  dir: z.string().default('.blocksmith'),
  undoDepth: z.number().int().min(0).max(50).default(5),
});

export const LoggingConfigSchema = z.object({
  level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  pretty: z.boolean().default(true),
});

export const ConfigSchema = z.object({
  connection: ConnectionConfigSchema,
  chat: ChatConfigSchema,
  minecraft: MinecraftConfigSchema,
  llm: LlmConfigSchema,
  build: BuildConfigSchema,
  survival: SurvivalConfigSchema,
  safety: SafetyConfigSchema,
  storage: StorageConfigSchema,
  logging: LoggingConfigSchema,
});

export type BlockSmithConfig = z.infer<typeof ConfigSchema>;
export type ConnectionConfig = z.infer<typeof ConnectionConfigSchema>;
export type ChatConfig = z.infer<typeof ChatConfigSchema>;
export type BuildConfig = z.infer<typeof BuildConfigSchema>;
export type SurvivalConfig = z.infer<typeof SurvivalConfigSchema>;
export type SafetyConfig = z.infer<typeof SafetyConfigSchema>;
export type LlmConfig = z.infer<typeof LlmConfigSchema>;
export type OllamaConfig = z.infer<typeof OllamaConfigSchema>;
export type OpenAiCompatConfig = z.infer<typeof OpenAiCompatConfigSchema>;
export type NvidiaNimConfig = z.infer<typeof NvidiaNimConfigSchema>;
export type AnthropicConfig = z.infer<typeof AnthropicConfigSchema>;
export type Capability = z.infer<typeof CapabilitySchema>;

export const defaultConfig: BlockSmithConfig = ConfigSchema.parse({
  connection: {},
  chat: {},
  minecraft: {},
  llm: {
    ollama: {},
    openai_compat: {},
    anthropic: {},
  },
  build: {},
  survival: {},
  safety: {},
  storage: {},
  logging: {},
});
