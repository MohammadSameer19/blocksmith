import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createConnection, createServer, isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ConnectionConfig } from '../config/schema.js';
import { translated } from './compatibility.js';

const directory = resolve('.blocksmith/viaproxy');
const file = 'ViaProxy-3.5.1.jar';
const jar = join(directory, file);
const digest = 'd2e5a69bea90e3b5d9e1c8be182070f9af22b008d1ba2ddae998bd3961be660c';
const url = 'https://github.com/ViaVersion/ViaProxy/releases/download/v3.5.1/' + file;

export function javaPath() {
  if (process.env.JAVA_HOME)
    return join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  const root = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Java');
  if (process.platform === 'win32' && existsSync(root)) {
    const jdk = readdirSync(root)
      .filter((d) => /^jdk-\d/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .find((d) => existsSync(join(root, d, 'bin/java.exe')));
    if (jdk) return join(root, jdk, 'bin/java.exe');
  }
  return 'java';
}

function verify(bytes: Buffer) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw new Error('ViaProxy checksum mismatch. Refusing to run ' + jar);
}

export async function ensureProxy(install = false) {
  if (existsSync(jar)) {
    verify(await readFile(jar));
    return;
  }
  if (!install) throw new Error('ViaProxy missing. Run pnpm run compat install first.');
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('ViaProxy download failed: HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  verify(bytes);
  await mkdir(directory, { recursive: true });
  await writeFile(jar, bytes, { flag: 'wx' });
}

export async function accountSetup() {
  await ensureProxy();
  console.log(
    'Add the bot Microsoft account in Accounts. Note its zero-based index and close ViaProxy without starting the server.',
  );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(javaPath(), ['-jar', file], { cwd: directory, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error('ViaProxy exited with code ' + code)),
    );
  });
}

export function proxyArgs(c: ConnectionConfig, server: string) {
  if (!translated.has(server)) throw new Error('Unsupported proxy target: ' + server);
  const host = isIP(c.host) === 6 ? '[' + c.host + ']' : c.host;
  return [
    '-Djava.awt.headless=true',
    '-jar',
    file,
    'cli',
    '--bind-address',
    '127.0.0.1:' + c.proxyPort,
    '--backend-address',
    host + ':' + c.port,
    '--backend-version',
    // ViaProxy parses flags as YAML. Preserve 26.2 etc. as strings.
    "'" + server + "'",
    '--auth-method',
    ...(c.auth === 'microsoft'
      ? ['account', '--minecraft-account-index', String(c.proxyAccount)]
      : ['none']),
  ];
}

function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(300, () => finish(false));
  });
}

export async function startProxy(c: ConnectionConfig, server: string) {
  await ensureProxy();
  await new Promise<void>((resolve, reject) => {
    const check = createServer();
    check.once('error', () =>
      reject(
        new Error('Local proxy port ' + c.proxyPort + ' is unavailable. Set connection.proxyPort.'),
      ),
    );
    check.listen(c.proxyPort, '127.0.0.1', () => check.close(() => resolve()));
  });
  const child = spawn(javaPath(), proxyArgs(c, server), {
    cwd: directory,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stop = () => {
    if (child.exitCode === null) child.kill();
  };
  process.once('exit', stop);
  child.once('exit', () => process.off('exit', stop));
  let output = '';
  let failed = '';
  child.on('error', (err) => {
    failed = err.message;
    process.off('exit', stop);
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output = (output + String(chunk)).slice(-16000);
    });
  try {
    for (let i = 0; i < 300; i++) {
      if (
        failed ||
        output.includes('Failed to load CLI arguments') ||
        child.exitCode !== null ||
        child.signalCode
      )
        break;
      if (/failed to bind|BindException/i.test(output)) break;
      if (
        output.includes('Binding proxy server to 127.0.0.1:' + c.proxyPort) &&
        (await listening(c.proxyPort)) &&
        child.exitCode === null &&
        !child.signalCode
      )
        return { child, stop };
      await delay(100);
    }
    throw new Error(
      'ViaProxy failed to start. Check Java 21+, the account index and .blocksmith/viaproxy/logs. ' +
        failed,
    );
  } catch (error) {
    stop();
    throw error;
  }
}
