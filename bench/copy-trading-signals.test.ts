import { describe, expect, it, vi } from "vitest";
import { Effect, Layer } from "effect";
import {
  applyCopySignalBoost,
  CopySignalLive,
  parseCopySignalPayload,
} from "../engine/copy-trading-signals.js";
import { CopySignalService } from "../engine/services.js";
import { ConfigService } from "../engine/config-service.js";
import { defaultAppConfig } from "./helpers.js";
import type { AgentDecision } from "../engine/types.js";

const wallet = "11111111111111111111111111111111";
const baseDecision = (action: AgentDecision["action"]): AgentDecision => {
  const common = { poolAddress: "pool", confidence: 0.7, reasoning: "base" };
  switch (action) {
    case "ENTER":
      return { ...common, action, positionSizeUsd: 100 };
    case "REBALANCE":
      return {
        ...common,
        action,
        rebalanceParams: { newLowerBinId: 1, newUpperBinId: 9, slippageBps: 50 },
      };
    case "EXIT":
      return { ...common, action };
    case "HOLD":
      return { ...common, action };
  }
};

describe("copy-trading signals", () => {
  it("boosts an eligible decision without exceeding the cap", () => {
    const result = applyCopySignalBoost(baseDecision("ENTER"), {
      boost: 0.2,
      wallets: [wallet],
      ignored: 0,
    });
    expect(result.confidence).toBe(0.75);
    expect(result.reasoning).toContain("copy-signal");
  });

  it("does not change deterministic EXIT decisions", () => {
    const result = applyCopySignalBoost(baseDecision("EXIT"), {
      boost: 0.05,
      wallets: [wallet],
      ignored: 0,
    });
    expect(result).toEqual(baseDecision("EXIT"));
  });

  it("ignores malformed and duplicate observations at the boundary", () => {
    const parsed = parseCopySignalPayload([
      { wallet, poolAddress: "pool", action: "ENTER", confidence: 0.8, observedAt: 1000 },
      { wallet, poolAddress: "pool", action: "INVALID", confidence: 0.8, observedAt: 1000 },
      {
        wallet: "not-a-wallet",
        poolAddress: "pool",
        action: "ENTER",
        confidence: 0.8,
        observedAt: 1000,
      },
    ]);
    expect(parsed).toHaveLength(1);
  });

  it("leaves disabled or zero-signal decisions unchanged", () => {
    const result = applyCopySignalBoost(baseDecision("HOLD"), {
      boost: 0,
      wallets: [],
      ignored: 2,
    });
    expect(result).toEqual(baseDecision("HOLD"));
  });
});

describe("CopySignalLive negative cache", () => {
  it("does not refetch a failing feed for every pool within the negative-cache window", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("down", { status: 503 });
    });
    try {
      const config = Layer.succeed(ConfigService, {
        ...defaultAppConfig(),
        copySignalsEnabled: true,
        copySignalsEndpoint: "https://signals.example/feed",
        copySignalWallets: [wallet],
      });
      const layer = Layer.provide(CopySignalLive, config);
      const program = Effect.gen(function* () {
        const svc = yield* CopySignalService;
        const first = yield* svc.getBoost("pool", 1_000_000);
        const callsAfterFirst = calls;
        const second = yield* svc.getBoost("pool", 1_010_000);
        return { first, second, callsAfterFirst };
      });
      const { first, second, callsAfterFirst } = await Effect.runPromise(
        program.pipe(Effect.provide(layer)),
      );
      expect(first.boost).toBe(0);
      expect(second.boost).toBe(0);
      expect(callsAfterFirst).toBeGreaterThan(0);
      // The second call (10s later, inside the 60s negative window) must not
      // trigger another fetch burst.
      expect(calls).toBe(callsAfterFirst);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);
});
