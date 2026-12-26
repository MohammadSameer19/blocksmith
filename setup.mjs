#!/usr/bin/env node
// Bootstrap from a fresh checkout with only Node and pnpm installed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(
    'node setup.mjs [--install]   Install missing dependencies, build and configure BlockSmith.\n  --install   Run the frozen pnpm install even when dependencies exist.',
  );
  process.exit(0);
}
console.log('\n  BLOCKSMITH   /   Installation\n');
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Mineflayer requires Node.js 22 or newer. Install it from https://nodejs.org/');
  process.exit(1);
}

function pnpm(argv, capture = false) {
  // Only fixed commands are passed to the Windows shell for pnpm.cmd.
  const windows = process.platform === 'win32';
  const result = spawnSync(
    windows ? 'cmd.exe' : 'pnpm',
    windows ? ['/d', '/c', 'pnpm.cmd', ...argv] : argv,
    {
      stdio: capture ? 'pipe' : 'inherit',
      encoding: 'utf8',
    },
  );
  if (result.status !== 0) {
    console.error(
      capture
        ? 'Install pnpm with npm install -g pnpm@10 and run setup again.'
        : 'Setup stopped. Check the error above and retry with node setup.mjs --install.',
    );
    process.exit(1);
  }
  return result.stdout;
}

const version = pnpm(['--version'], true).trim();
if (parseInt(version, 10) < 9) {
  console.error('Update pnpm with npm install -g pnpm@10');
  process.exit(1);
}
console.log('  [1/3] Node ' + process.version + '  /  pnpm ' + version);
const { dependencies, devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
if (
  args.includes('--install') ||
  Object.keys({ ...dependencies, ...devDependencies }).some(
    (name) => !existsSync('node_modules/' + name),
  )
) {
  console.log('  [2/3] Installing dependencies from pnpm-lock.yaml');
  pnpm(['install', '--frozen-lockfile']);
} else {
  console.log('  [2/3] Dependencies found');
}
console.log('  [3/3] Building BlockSmith');
pnpm(['run', 'build']);
const child = spawnSync(process.execPath, ['dist/index.js', 'setup'], { stdio: 'inherit' });
process.exitCode = child.status ?? 1;
