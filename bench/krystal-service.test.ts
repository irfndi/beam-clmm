import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearKrystalCache,
  enrichPoolFromKrystal,
  fetchKrystalUniverse,
  type KrystalPoolStats,
} from "../engine/krystal-service.js";
import type { PoolState } from "../engine/types.js";

const pool: PoolState = {
  address: "0xpool",
  tokenX: "0xaaa",
  tokenY: "0xbbb",
  tokenXSymbol: "TOKEN",
  tokenYSymbol: "TOKEN",
  tvlUsd: 1,
  volume24hUsd: 0,
  fees24hUsd: 0,
  apr: 0,
  activeBinId: 0,
  binStep: 1,
  currentPrice: 1,
  timestamp: 1,
};

const stats: KrystalPoolStats = {
  tvlUsd: 100,
  volume24hUsd: 200,
  feeUsd24h: 3,
  apr: 10,
  drawdown24h: -1,
  priceVolatility: 2,
  feeTier: 3000,
  lpFee: 0.003,
  dynamicFee: false,
  protocolFee: 0,
  token0Symbol: "ETH",
  token1Symbol: "USDG",
  token0Address: "0xbbb",
  token1Address: "0xaaa",
};

describe("Krystal universe fetch backoff (BR)", () => {
  beforeEach(() => clearKrystalCache());

  it("does not retry a failed fetch on the next call", async () => {
    let calls = 0;
    const failing = {
      fetchImpl: async () => {
        calls++;
        return new Response("Just a moment...", { status: 403 });
      },
    };
    expect((await fetchKrystalUniverse(failing)).size).toBe(0);
    expect((await fetchKrystalUniverse(failing)).size).toBe(0);
    expect(calls).toBe(1);
  });

  it("shares one in-flight fetch across concurrent callers", async () => {
    vi.stubEnv("KRYSTAL_API_URLS", "");
    vi.stubEnv("KRYSTAL_API_URL", "");
    try {
      let calls = 0;
      const fetchImpl = async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return Response.json({
          result: [
            {
              poolAddress: "0xPool",
              tvlUsd: 100,
              stat24h: { volumeUsd: 10, feeUsd: 1, apr: 5 },
              token0: { symbol: "A", address: "0xaaa" },
              token1: { symbol: "B", address: "0xbbb" },
            },
          ],
        });
      };
      const [a, b] = await Promise.all([
        fetchKrystalUniverse({ fetchImpl }),
        fetchKrystalUniverse({ fetchImpl }),
      ]);
      expect(a.size).toBe(1);
      expect(b.size).toBe(1);
      expect(calls).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails over to the next base URL when the primary rejects", async () => {
    vi.stubEnv("KRYSTAL_API_URLS", "");
    vi.stubEnv("KRYSTAL_API_URL", "");
    try {
      const seen: string[] = [];
      const fetchImpl = async (input: string | URL | Request) => {
        const url =
          input instanceof Request ? input.url : input instanceof URL ? input.href : input;
        seen.push(url);
        if (url.startsWith("https://primary.example/")) {
          return new Response("challenged", { status: 403 });
        }
        return Response.json({
          result: [
            {
              poolAddress: "0xPool",
              tvlUsd: 100,
              stat24h: { volumeUsd: 10, feeUsd: 1, apr: 5 },
              token0: { symbol: "A", address: "0xaaa" },
              token1: { symbol: "B", address: "0xbbb" },
            },
          ],
        });
      };
      const pools = await fetchKrystalUniverse({
        baseUrls: ["https://primary.example", "https://secondary.example"],
        fetchImpl,
      });
      expect(pools.size).toBe(1);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toContain("primary.example");
      expect(seen[1]).toContain("secondary.example");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("Krystal pool enrichment", () => {
  it("maps Krystal leg symbols to the adapter token order", () => {
    const enriched = enrichPoolFromKrystal(pool, stats);
    expect(enriched.tokenXSymbol).toBe("USDG");
    expect(enriched.tokenYSymbol).toBe("ETH");
    expect(enriched.statsSource).toBe("krystal");
  });
});
