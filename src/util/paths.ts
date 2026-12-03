import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function projectRoot(): string {
  // src/util/paths.ts -> project root, dist/util/paths.js -> project root
  return fileURLToPath(new URL('../../', import.meta.url));
}

export function dataDir(): string {
  const root = join(projectRoot(), 'data');
  if (existsSync(root)) return root;
  return join(projectRoot(), 'dist', 'data');
}

export function promptsDir(): string {
  return join(projectRoot(), 'src', 'agents', 'prompts');
}

export function storageDir(configDir?: string): string {
  return join(process.cwd(), configDir ?? '.blocksmith');
}

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function readJsonFile<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await ensureDir(dirname(path));
  const temp = `${path}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temp, path);
}

export async function readTextFile(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  await ensureDir(dirname(path));
  await writeFile(path, content, 'utf8');
}

export function resolveDataPath(...parts: string[]): string {
  return join(dataDir(), ...parts);
}

export function builtPromptsDir(): string {
  return join(projectRoot(), 'dist', 'agents', 'prompts');
}

export function sourcePromptsDir(): string {
  return promptsDir();
}
