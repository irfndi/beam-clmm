import { describe, it, expect } from "vitest";
import { evaluateRisk } from "../engine/risk-service.js";
import type { AgentDecision, Position } from "../engine/types.js";

function makeDecision(overrides: Partial<AgentDecision> = {}): AgentDecision {
  const common = {
    poolAddress: overrides.poolAddress ?? "TestPool111111111111111111111111111111111111",
    confidence: overrides.confidence ?? 0.75,
    reasoning: overrides.reasoning ?? "Test decision",
    ...(overrides.positionId !== undefined && { positionId: overrides.positionId }),
  };
  switch (overrides.action ?? "HOLD") {
    case "ENTER":
      return {
        ...common,
        action: "ENTER",
        positionSizeUsd:
          "positionSizeUsd" in overrides && overrides.positionSizeUsd !== undefined
            ? overrides.positionSizeUsd
            : 100,
      };
    case "REBALANCE":
      return {
        ...common,
        action: "REBALANCE",
        rebalanceParams:
          "rebalanceParams" in overrides && overrides.rebalanceParams !== undefined
            ? overrides.rebalanceParams
            : { newLowerBinId: 4980, newUpperBinId: 5020, slippageBps: 50 },
      };
    case "EXIT":
      return { ...common, action: "EXIT" };
    case "HOLD":
      return { ...common, action: "HOLD" };
  }
}

function makeContext(
  overrides: Partial<{
    openPositions: ReadonlyArray<Position>;
    portfolioValueUsd: number;
    recentPnlUsd: number;
    poolAddress: string;
    activeBinId: number;
    observedPriceRangePct: number;
  }> = {},
) {
  // SAFETY: the base risk fixture intentionally supplies the minimal position list shape.
  return {
    openPositions: [] as ReadonlyArray<Position>,
    portfolioValueUsd: 10_000,
    recentPnlUsd: 0,
    poolAddress: "TestPool111111111111111111111111111111111111",
    ...overrides,
  };
}

describe("RiskEngine", () => {
  const riskConfig = {
    confidenceThreshold: 0.65,
    maxRebalanceRangeBins: 50,
    stopLossPct: 0.15,
    maxPerPoolAllocationPct: 0.3,
    maxPositionsPerPool: 2,
    maxObservedPriceRangePct: 30,
  };

  describe("confidence gate", () => {
    it("rejects decisions below confidence threshold", () => {
      const decision = makeDecision({ confidence: 0.5 });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("Confidence");
    });

    it("approves decisions at threshold", () => {
      const decision = makeDecision({ confidence: 0.65 });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(true);
    });
  });

  describe("EXIT always approved", () => {
    it("approves EXIT regardless of other conditions", () => {
      const decision = makeDecision({ action: "EXIT", confidence: 0.9 });
      const result = evaluateRisk(riskConfig, decision, makeContext({ recentPnlUsd: -5000 }));
      expect(result.approved).toBe(true);
    });

    it("approves EXIT below the confidence threshold (capital protection beats confidence)", () => {
      const strictConfig = { ...riskConfig, confidenceThreshold: 0.9 };
      const decision = makeDecision({ action: "EXIT", confidence: 0.3 });
      const result = evaluateRisk(strictConfig, decision, makeContext());
      expect(result.approved).toBe(true);
    });

    it("rejects ENTER below the confidence threshold", () => {
      const strictConfig = { ...riskConfig, confidenceThreshold: 0.9 };
      const decision = makeDecision({ action: "ENTER", confidence: 0.3, positionSizeUsd: 100 });
      const result = evaluateRisk(strictConfig, decision, makeContext());
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("Confidence");
    });

    it("rejects non-EXIT confidence above 1 (malformed, not extra-sure)", () => {
      const decision = makeDecision({ action: "ENTER", confidence: 999, positionSizeUsd: 100 });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("exceeds maximum 1");
    });

    it("still approves EXIT with confidence above 1 (capital protection beats the domain gate)", () => {
      const decision = makeDecision({ action: "EXIT", confidence: 999 });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(true);
    });
  });

  describe("drawdown gate", () => {
    it("pauses ENTER on deep drawdown", () => {
      const decision = makeDecision({ action: "ENTER", confidence: 0.8, positionSizeUsd: 100 });
      const result = evaluateRisk(
        riskConfig,
        decision,
        makeContext({ portfolioValueUsd: 10_000, recentPnlUsd: -1100 }),
      );
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("drawdown");
    });
  });

  describe("position size cap", () => {
    it("caps oversized ENTER positions", () => {
      const decision = makeDecision({ action: "ENTER", confidence: 0.8, positionSizeUsd: 5000 });
      const result = evaluateRisk(riskConfig, decision, makeContext({ portfolioValueUsd: 10_000 }));
      expect(result.approved).toBe(true);
      expect(result.adjustedSizeUsd).toBe(3000);
    });

    it("derives the cap from maxPerPoolAllocationPct (config, not hardcode)", () => {
      const config25 = { ...riskConfig, maxPerPoolAllocationPct: 0.25 };
      const decision = makeDecision({ action: "ENTER", confidence: 0.8, positionSizeUsd: 5000 });
      const result = evaluateRisk(config25, decision, makeContext({ portfolioValueUsd: 10_000 }));
      expect(result.approved).toBe(true);
      expect(result.adjustedSizeUsd).toBe(2500);
      expect(result.reason).toContain("25%");
    });

    it("rejects ENTER below the minimum entry size outright", () => {
      const decision = makeDecision({ action: "ENTER", confidence: 0.8, positionSizeUsd: 2 });
      const result = evaluateRisk(riskConfig, decision, makeContext({ portfolioValueUsd: 10_000 }));
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("minimum entry size");
    });

    it("rejects a headroom clamp below the minimum entry size (no dust entries)", () => {
      // Existing pool exposure fills the cap so tightly that the remaining
      // headroom is $5 — the old code approved a $5 deposit here; the floor
      // must reject it instead.
      const position: Position = {
        id: "pos-1",
        poolAddress: "TestPool111111111111111111111111111111111111",
        poolName: "Test",
        lowerBinId: 4990,
        upperBinId: 5010,
        liquidityShares: 1000n,
        depositedUsd: 2995,
        currentValueUsd: 2995,
        unrealizedPnlUsd: 0,
        feesEarnedUsd: 0,
        openedAt: Date.now(),
      };
      const decision = makeDecision({ action: "ENTER", confidence: 0.85, positionSizeUsd: 29 });
      const result = evaluateRisk(
        riskConfig,
        decision,
        makeContext({ portfolioValueUsd: 10_000, openPositions: [position] }),
      );
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("below the");
      expect(result.reason).toContain("minimum entry size");
    });
  });

  describe("stop-loss", () => {
    it("rejects HOLD when stop-loss triggered", () => {
      const positions: ReadonlyArray<Position> = [
        {
          id: "pos-1",
          poolAddress: "TestPool111111111111111111111111111111111111",
          poolName: "Test",
          lowerBinId: 4990,
          upperBinId: 5010,
          liquidityShares: 1000n,
          depositedUsd: 1000,
          currentValueUsd: 800,
          unrealizedPnlUsd: -200,
          feesEarnedUsd: 0,
          openedAt: Date.now(),
        },
      ];
      const decision = makeDecision({ action: "HOLD", confidence: 0.8 });
      const result = evaluateRisk(riskConfig, decision, makeContext({ openPositions: positions }));
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("Stop-loss");
    });
  });

  describe("REBALANCE validation", () => {
    it("rejects inverted bin range", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 5010, newUpperBinId: 4990, slippageBps: 50 },
      });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("Invalid rebalance range");
    });

    it("rejects overly wide bin range", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 4900, newUpperBinId: 5050, slippageBps: 50 },
      });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("exceeds max");
    });

    it("approves valid bin range", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 4985, newUpperBinId: 5015, slippageBps: 50 },
      });
      const result = evaluateRisk(riskConfig, decision, makeContext());
      expect(result.approved).toBe(true);
    });

    it("rejects a range that does not contain the active bin", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 1, newUpperBinId: 10, slippageBps: 50 },
      });
      const result = evaluateRisk(riskConfig, decision, makeContext({ activeBinId: 10_000 }));
      expect(result.approved).toBe(false);
      expect(result.reason).toMatch(/does not contain active bin/);
    });

    it("approves a range that contains the active bin", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 9_990, newUpperBinId: 10_010, slippageBps: 50 },
      });
      const result = evaluateRisk(riskConfig, decision, makeContext({ activeBinId: 10_000 }));
      expect(result.approved).toBe(true);
    });
  });

  describe("observed-volatility gate (4a)", () => {
    const enter = makeDecision({ action: "ENTER", confidence: 0.8, positionSizeUsd: 500 });

    it("rejects an ENTER whose measured 24h range exceeds the cap", () => {
      const result = evaluateRisk(riskConfig, enter, makeContext({ observedPriceRangePct: 48 }));
      expect(result.approved).toBe(false);
      expect(result.reason).toContain("48.0% exceeds 30% cap");
    });

    it("approves an ENTER within the cap", () => {
      const result = evaluateRisk(riskConfig, enter, makeContext({ observedPriceRangePct: 12.5 }));
      expect(result.approved).toBe(true);
    });

    it("skips the gate when no trusted range is available (undefined)", () => {
      const result = evaluateRisk(riskConfig, enter, makeContext());
      expect(result.approved).toBe(true);
    });

    it("does not gate REBALANCE on pool volatility", () => {
      const decision = makeDecision({
        action: "REBALANCE",
        confidence: 0.8,
        rebalanceParams: { newLowerBinId: 9_990, newUpperBinId: 10_010, slippageBps: 50 },
      });
      const result = evaluateRisk(
        riskConfig,
        decision,
        makeContext({ activeBinId: 10_000, observedPriceRangePct: 90 }),
      );
      expect(result.approved).toBe(true);
    });
  });
});
