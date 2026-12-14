import { describe, it, expect, beforeEach } from "vitest";
import {
  clearDexScreenerCache,
  dexScreenerChainSlug,
  enrichPoolFromDexScreener,
  getDexScreenerPoolStats,
  parseDexScreenerPair,
} from "../engine/dexscreener-service.js";
import { makePool } from "./helpers.js";

const POOL = "0x1234567890AbcdEF1234567890aBcdef12345678";

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- test fixture builder for a wire payload; parser under test validates every field.
function pairPayload(overrides: Record<string, unknown> = {}) {
  const pair = {
    chainId: "base",
    dexId: "uniswap",
    pairAddress: POOL,
    labels: ["v3"],
    baseToken: { address: "0xaaa", symbol: "WETH" },
    quoteToken: { address: "0xbbb", symbol: "USDC" },
    priceNative: "2000",
    priceUsd: "3000",
    volume: { h24: 125_000, h6: 30_000, m5: 900 },
    liquidity: { usd: 850_000, base: 10, quote: 20 },
    ...overrides,
  };
  return { schemaVersion: "1.0.0", pairs: [pair] };
}

describe("dexScreenerChainSlug", () => {
  it("maps both registered chains, null otherwise", () => {
    expect(dexScreenerChainSlug(8453)).toBe("base");
    expect(dexScreenerChainSlug(4663)).toBe("robinhood");
    expect(dexScreenerChainSlug(1)).toBeNull();
  });
});

describe("parseDexScreenerPair", () => {
  it("parses tvl/volume and models fees from the caller fee rate", () => {
    const stats = parseDexScreenerPair(pairPayload(), POOL, 0.0005);
    expect(stats).not.toBeNull();
    expect(stats!.tvlUsd).toBe(850_000);
    expect(stats!.volume24hUsd).toBe(125_000);
    expect(stats!.volume5mUsd).toBe(900);
    expect(stats!.fees24hUsd).toBeCloseTo(62.5, 8);
    expect(stats!.basePriceUsd).toBe(3000);
    expect(stats!.quotePriceUsd).toBeCloseTo(1.5, 8);
  });

  it("matches pairAddress case-insensitively and refuses other pairs", () => {
    expect(parseDexScreenerPair(pairPayload(), POOL.toLowerCase(), 0.0005)).not.toBeNull();
    expect(
      parseDexScreenerPair(pairPayload(), "0x000000000000000000000000000000000000dEaD", 0.0005),
    ).toBeNull();
  });

  it("refuses dead pools (non-positive liquidity or volume)", () => {
    expect(
      parseDexScreenerPair(
        pairPayload({ liquidity: { usd: 0 } }),
        POOL,
        0.0005,
      ),
    ).toBeNull();
    expect(
      parseDexScreenerPair(pairPayload({ volume: { h24: 0 } }), POOL, 0.0005),
    ).toBeNull();
  });

  it("returns null for malformed payloads", () => {
    expect(parseDexScreenerPair(null, POOL, 0.0005)).toBeNull();
    expect(parseDexScreenerPair({ pairs: "nope" }, POOL, 0.0005)).toBeNull();
    expect(parseDexScreenerPair({ pairs: [] }, POOL, 0.0005)).toBeNull();
    expect(parseDexScreenerPair({ pairs: [42] }, POOL, 0.0005)).toBeNull();
  });
});

describe("getDexScreenerPoolStats caching", () => {
  beforeEach(() => clearDexScreenerCache());

  it("serves repeat calls from cache without refetching", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return Response.json(pairPayload());
    };
    const first = await getDexScreenerPoolStats(POOL, 0.0005, { fetchImpl });
    const second = await getDexScreenerPoolStats(POOL, 0.0005, { fetchImpl });
    expect(first?.tvlUsd).toBe(850_000);
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it("backs off after failures instead of hammering per cycle", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response("rate limited", { status: 429 });
    };
    expect(await getDexScreenerPoolStats(POOL, 0.0005, { fetchImpl })).toBeNull();
    expect(await getDexScreenerPoolStats(POOL, 0.0005, { fetchImpl })).toBeNull();
    expect(calls).toBe(1);
  });

  it("never throws on fetch rejection", async () => {
    const fetchImpl = async () => {
      throw new Error("network down");
    };
    await expect(getDexScreenerPoolStats(POOL, 0.0005, { fetchImpl })).resolves.toBeNull();
  });
});

describe("enrichPoolFromDexScreener", () => {
  it("tags dexscreener provenance with measured TVL/volume and modeled fees", () => {
    const pool = makePool({ address: POOL, tvlUsd: 1, volume24hUsd: 0, fees24hUsd: 0 });
    const stats = parseDexScreenerPair(pairPayload(), pool.address, 0.0005);
    expect(stats).not.toBeNull();
    const enriched = enrichPoolFromDexScreener(pool, stats!);
    expect(enriched.statsSource).toBe("dexscreener");
    expect(enriched.tvlUsd).toBe(850_000);
    expect(enriched.volume24hUsd).toBe(125_000);
    expect(enriched.fees24hUsd).toBeCloseTo(62.5, 8);
  });
});
