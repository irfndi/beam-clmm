import { describe, it, expect } from "vitest";
import { KeyedCache } from "../engine/keyed-cache.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("KeyedCache", () => {
  it("dedups concurrent same-key loads into one loader call", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 10 });
    let calls = 0;
    const loader = async () => {
      calls++;
      await sleep(20);
      return 42;
    };
    const [a, b, c] = await Promise.all([
      cache.get("k", loader),
      cache.get("k", loader),
      cache.get("k", loader),
    ]);
    expect([a, b, c]).toEqual([42, 42, 42]);
    expect(calls).toBe(1);
    // Settled hit within TTL: still no reload.
    expect(await cache.get("k", loader)).toBe(42);
    expect(calls).toBe(1);
  });

  it("different keys load independently", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 10 });
    let calls = 0;
    const loader = async () => ++calls;
    expect(await cache.get("a", loader)).toBe(1);
    expect(await cache.get("b", loader)).toBe(2);
  });

  it("never caches failures: rejection evicts, next call retries", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 10 });
    let attempts = 0;
    const flaky = async () => {
      attempts++;
      if (attempts === 1) throw new Error("transient");
      return 7;
    };
    await expect(cache.get("k", flaky)).rejects.toThrow("transient");
    expect(cache.size).toBe(0);
    expect(await cache.get("k", flaky)).toBe(7);
    expect(attempts).toBe(2);
  });

  it("sync-throwing loaders surface as rejections and are not cached", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 10 });
    await expect(
      cache.get("k", () => {
        throw new Error("sync boom");
      }),
    ).rejects.toThrow("sync boom");
    expect(cache.size).toBe(0);
  });

  it("expires entries after TTL and reloads", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 25, maxEntries: 10 });
    let calls = 0;
    const loader = async () => ++calls;
    expect(await cache.get("k", loader)).toBe(1);
    await sleep(40);
    expect(await cache.get("k", loader)).toBe(2);
  });

  it("peek returns only fresh settled values", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 150, maxEntries: 10 });
    expect(cache.peek("missing")).toBeUndefined();
    void cache.get("k", async () => {
      await sleep(15);
      return 9;
    });
    expect(cache.peek("k")).toBeUndefined(); // in-flight
    await sleep(40);
    expect(cache.peek("k")).toBe(9);
    await sleep(150);
    expect(cache.peek("k")).toBeUndefined(); // expired
  });

  it("bounds size with oldest-accessed eviction; hits refresh recency", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 2 });
    const loader = async () => 1;
    await cache.get("a", loader);
    await cache.get("b", loader);
    await cache.get("a", loader); // touch a → b becomes oldest
    await cache.get("c", loader); // evicts b
    expect(cache.size).toBe(2);
    expect(cache.peek("a")).toBe(1);
    expect(cache.peek("b")).toBeUndefined();
    expect(cache.peek("c")).toBe(1);
  });

  it("invalidate and clear drop entries", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: 60_000, maxEntries: 10 });
    await cache.get("a", async () => 1);
    cache.invalidate("a");
    expect(cache.peek("a")).toBeUndefined();
    await cache.get("b", async () => 2);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("supports Infinity TTL for immutable entries", async () => {
    const cache = new KeyedCache<string, number>({ ttlMs: Infinity, maxEntries: 10 });
    let calls = 0;
    const loader = async () => ++calls;
    await cache.get("k", loader);
    await sleep(10);
    expect(await cache.get("k", loader)).toBe(1);
    expect(calls).toBe(1);
  });
});
