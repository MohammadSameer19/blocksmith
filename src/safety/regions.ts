import { readJsonFile, writeJsonFile } from '../util/paths.js';
import { normalizeBox, type Vec3 } from '../util/vec.js';

export interface ProtectedRegion {
  name: string;
  owner: string;
  from: Vec3;
  to: Vec3;
  createdAt: string;
}

export interface RegionOverlap {
  region: ProtectedRegion;
  volume: number;
}

function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 40);
}

/** Persistent named cuboids that builds may not overwrite. */
export class RegionStore {
  readonly path: string;
  private regions: ProtectedRegion[] = [];
  private loaded = false;

  constructor(path: string) {
    this.path = path;
  }

  async load(): Promise<ProtectedRegion[]> {
    try {
      const data = await readJsonFile<ProtectedRegion[] | { regions?: ProtectedRegion[] }>(
        this.path,
      );
      this.regions = Array.isArray(data) ? data : (data.regions ?? []);
    } catch {
      this.regions = [];
    }
    this.loaded = true;
    return this.list();
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
  }

  private async persist(): Promise<void> {
    await writeJsonFile(this.path, { regions: this.regions });
  }

  list(): ProtectedRegion[] {
    return [...this.regions].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): ProtectedRegion | undefined {
    const normalized = normalizeName(name);
    return this.regions.find((region) => region.name === normalized);
  }

  async add(name: string, owner: string, a: Vec3, b: Vec3): Promise<ProtectedRegion> {
    await this.ensureLoaded();
    const normalized = normalizeName(name);
    if (!normalized) throw new Error('Region name must contain letters or digits');
    const bounds = normalizeBox(a, b);
    const existing = this.regions.find((region) => region.name === normalized);
    const region: ProtectedRegion = {
      name: normalized,
      owner,
      from: bounds.min,
      to: bounds.max,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    if (existing) this.regions = this.regions.filter((entry) => entry.name !== normalized);
    this.regions.push(region);
    await this.persist();
    return region;
  }

  async remove(name: string): Promise<boolean> {
    await this.ensureLoaded();
    const normalized = normalizeName(name);
    const before = this.regions.length;
    this.regions = this.regions.filter((region) => region.name !== normalized);
    if (this.regions.length === before) return false;
    await this.persist();
    return true;
  }

  /** Any region intersecting the build volume blocks the build. */
  overlaps(from: Vec3, to: Vec3): RegionOverlap[] {
    const box = normalizeBox(from, to);
    const overlaps: RegionOverlap[] = [];
    for (const region of this.regions) {
      const min: Vec3 = [
        Math.max(box.min[0], region.from[0]),
        Math.max(box.min[1], region.from[1]),
        Math.max(box.min[2], region.from[2]),
      ];
      const max: Vec3 = [
        Math.min(box.max[0], region.to[0]),
        Math.min(box.max[1], region.to[1]),
        Math.min(box.max[2], region.to[2]),
      ];
      if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) continue;
      overlaps.push({
        region,
        volume: (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1),
      });
    }
    return overlaps;
  }
}
