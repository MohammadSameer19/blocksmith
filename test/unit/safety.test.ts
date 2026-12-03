import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Allowlist } from '../../src/safety/allowlist.js';
import { QuotaTracker } from '../../src/safety/quotas.js';
import { RegionStore } from '../../src/safety/regions.js';
import { RateLimiter } from '../../src/executor/throttle.js';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'blocksmith-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('Allowlist', () => {
  it('allows anyone when empty', () => {
    const allowlist = new Allowlist([]);
    expect(allowlist.enabled).toBe(false);
    expect(allowlist.allows('Anyone')).toBe(true);
  });

  it('matches names case-insensitively and ignores blanks', () => {
    const allowlist = new Allowlist([' Alice ', '', 'Bob']);
    expect(allowlist.enabled).toBe(true);
    expect(allowlist.allows('alice')).toBe(true);
    expect(allowlist.allows('BOB')).toBe(true);
    expect(allowlist.allows('mallory')).toBe(false);
  });

  it('recognizes operators case-insensitively', () => {
    const allowlist = new Allowlist([]);
    expect(allowlist.isOp('Alice', ['alice', 'Bob'])).toBe(true);
    expect(allowlist.isOp('carol', ['alice'])).toBe(false);
  });
});

describe('QuotaTracker', () => {
  it('tracks usage inside a rolling window', () => {
    const now = 1_000_000;
    const quotas = new QuotaTracker(10, 60_000);
    expect(quotas.check('alice', 10, now)).toEqual({ allowed: true, remaining: 10, limit: 10 });
    expect(quotas.consume('alice', 7, now)).toBe(true);
    expect(quotas.used('alice', now)).toBe(7);
    expect(quotas.check('alice', 3, now).allowed).toBe(true);
    expect(quotas.consume('alice', 4, now)).toBe(false);
    expect(quotas.used('alice', now)).toBe(7);
  });

  it('resets after the window and supports explicit resets', () => {
    const now = 1_000_000;
    const quotas = new QuotaTracker(5, 1_000);
    quotas.consume('alice', 5, now);
    expect(quotas.check('alice', 1, now).allowed).toBe(false);
    expect(quotas.check('alice', 5, now + 1_000)).toEqual({
      allowed: true,
      remaining: 5,
      limit: 5,
    });

    quotas.consume('bob', 5, now);
    quotas.reset('bob');
    expect(quotas.used('bob', now)).toBe(0);
    quotas.consume('alice', 5, now);
    quotas.reset();
    expect(quotas.used('alice', now)).toBe(0);
  });
});

describe('RegionStore', () => {
  it('persists regions and finds only intersecting volumes', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'regions.json');
    const store = new RegionStore(file);
    expect(await store.load()).toEqual([]);

    const region = await store.add('Spawn Point', 'alice', [10, 60, 10], [0, 64, 0]);
    expect(region.name).toBe('spawnpoint');
    expect(region.from).toEqual([0, 60, 0]);
    expect(region.to).toEqual([10, 64, 10]);
    expect(region.createdAt).toMatch(/^\d{4}-/);

    expect(store.overlaps([5, 62, 5], [6, 63, 6])).toEqual([
      { region: expect.objectContaining({ name: 'spawnpoint' }), volume: 8 },
    ]);
    expect(store.overlaps([20, 60, 20], [21, 64, 21])).toEqual([]);

    const reloaded = new RegionStore(file);
    expect((await reloaded.load()).map((entry) => entry.name)).toEqual(['spawnpoint']);
    expect(reloaded.get('SPAWN POINT')?.owner).toBe('alice');
    expect(await reloaded.remove('spawnpoint')).toBe(true);
    expect(await reloaded.remove('spawnpoint')).toBe(false);
    expect(reloaded.list()).toEqual([]);
  });

  it('rejects empty names', async () => {
    const directory = await temporaryDirectory();
    const store = new RegionStore(join(directory, 'regions.json'));
    await expect(store.add('!!!', 'alice', [0, 0, 0], [1, 1, 1])).rejects.toThrow(
      /letters or digits/,
    );
  });
});

describe('RateLimiter', () => {
  it('clamps the configured rate', () => {
    expect(new RateLimiter(0).commandsPerSecond).toBe(1);
    expect(new RateLimiter(500).commandsPerSecond).toBe(100);
    expect(new RateLimiter(10).commandsPerSecond).toBe(10);
  });

  it('waits between calls', async () => {
    const limiter = new RateLimiter(100);
    await limiter.wait();
    const started = Date.now();
    await limiter.wait();
    expect(Date.now() - started).toBeGreaterThanOrEqual(5);
  });

  it('can be aborted while waiting', async () => {
    const limiter = new RateLimiter(1);
    await limiter.wait();
    const controller = new AbortController();
    const waiting = limiter.wait(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow();
  });
});
