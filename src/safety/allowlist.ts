/** Enforces the chat allowlist. An empty allowlist means "anyone". */
export class Allowlist {
  private readonly names: Set<string>;

  constructor(names: string[]) {
    this.names = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  }

  get enabled(): boolean {
    return this.names.size > 0;
  }

  allows(name: string): boolean {
    if (this.names.size === 0) return true;
    return this.names.has(name.toLowerCase());
  }

  /** Operators may use destructive commands such as !stop. */
  isOp(name: string, ops: string[]): boolean {
    const normalized = new Set(ops.map((entry) => entry.trim().toLowerCase()).filter(Boolean));
    return normalized.has(name.toLowerCase());
  }
}
