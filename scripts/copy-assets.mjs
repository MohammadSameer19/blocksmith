import { cp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Copy runtime assets into dist so a packaged build is self-contained.
 * `data/` and `config/` stay at the project root for normal installs; the
 * copies under dist are a fallback for deployments that only ship dist.
 */
const assets = [
  { from: 'data', to: 'dist/data' },
  { from: 'config', to: 'dist/config' },
  { from: 'src/agents/prompts', to: 'dist/agents/prompts' },
];

for (const asset of assets) {
  if (!existsSync(asset.from)) continue;
  await mkdir(join(asset.to, '..'), { recursive: true });
  await cp(asset.from, asset.to, { recursive: true });
  console.log(`copied ${asset.from} -> ${asset.to}`);
}
