/**
 * Minimal Promise-based keyed TTL cache with in-flight deduplication.
 *
 * Why not Effect `Cache`: the adapter interior is plain async/Promise and
 * the universe services are module-global Promise functions; an Effect
 * Cache would need runPromise bridging on hot paths and (per Effect v4
 * semantics) caches failures until TTL, contradicting the established
 * "errors are never cached" behavior of every call site migrated here.
 *
 * Semantics:
 * - `get` stores the loader's promise synchronously, so concurrent
 *   same-key callers share ONE fetch (the dedup every hand-rolled cache
 *   in this codebase lacked).
 * - Rejected loaders are evicted immediately — failures are never cached;
 *   callers that want stale-on-error wrap that inside their loader.
 * - Entries expire after `ttlMs` (Infinity allowed for immutable facts);
 *   `peek` returns only a fresh, settled value.
 * - Bounded: inserting past `maxEntries` evicts the oldest-accessed entry
 *   (hits refresh recency), matching the tick-word/retry-log precedents.
 */
export class KeyedCache<K, V> {
  private readonly entries = new Map<K, KeyedCacheEntry<V>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(opts: { readonly ttlMs: number; readonly maxEntries: number }) {
    this.ttlMs = opts.ttlMs;
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  /** Fresh settled value for key, or undefined (missing/expired/in-flight). */
  peek(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.hasValue ? entry.value : undefined;
  }

  invalidate(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get(key: K, loader: () => Promise<V>): Promise<V> {
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing !== undefined && now < existing.expiresAt) {
      // Refresh recency for oldest-first eviction.
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing.promise;
    }
    if (existing !== undefined) this.entries.delete(key);

    let promise: Promise<V>;
    try {
      promise = Promise.resolve(loader());
    } catch (err) {
      promise = Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    // SAFETY: placeholder until the loader resolves; hasValue gates every
    // read of `value` (peek), so the unset slot is never observed.
    const entry: KeyedCacheEntry<V> = {
      promise,
      value: undefined as V,
      hasValue: false,
      expiresAt: now + this.ttlMs,
    };
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    promise.then(
      (value) => {
        if (this.entries.get(key) === entry) {
          entry.value = value;
          entry.hasValue = true;
        }
      },
      () => {
        if (this.entries.get(key) === entry) {
          this.entries.delete(key);
        }
      },
    );
    return promise;
  }
}

interface KeyedCacheEntry<V> {
  promise: Promise<V>;
  value: V;
  hasValue: boolean;
  expiresAt: number;
}
