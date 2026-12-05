export const LOSS_RETENTION_MS = 60_000;

export interface LossTracker {
  mark(): void;
  unmark(): void;
  settle(committed: boolean): void;
}

export class OwnershipLosses {
  readonly #lostAt = new Map<string, number>();
  readonly #clock: () => number;
  readonly #retainMs: number;

  constructor(clock: () => number = () => performance.now(), retainMs = LOSS_RETENTION_MS) {
    this.#clock = clock;
    this.#retainMs = retainMs;
  }

  heldOwnerAt(orgId: string, userId: string, arrivedAt: number): boolean {
    const lostAt = this.#lostAt.get(key(orgId, userId));
    return lostAt !== undefined && arrivedAt < lostAt;
  }

  size(): number {
    return this.#lostAt.size;
  }

  track(orgId: string, userId: string): LossTracker {
    const k = key(orgId, userId);
    let marked = false;
    let prior: number | undefined;
    const restore = (): void => {
      if (prior === undefined) this.#lostAt.delete(k);
      else this.#lostAt.set(k, prior);
    };
    return {
      mark: () => {
        if (marked) return;
        prior = this.#lostAt.get(k);
        this.#lostAt.set(k, Number.POSITIVE_INFINITY);
        marked = true;
      },
      unmark: () => {
        if (!marked) return;
        restore();
        marked = false;
      },
      settle: (committed) => {
        if (!marked) return;
        if (committed) this.#lostAt.set(k, this.#clock());
        else restore();
        marked = false;
        this.#prune();
      },
    };
  }

  #prune(): void {
    const horizon = this.#clock() - this.#retainMs;
    for (const [k, at] of this.#lostAt) if (at < horizon) this.#lostAt.delete(k);
  }
}

function key(orgId: string, userId: string): string {
  return `${orgId}\u0000${userId}`;
}
