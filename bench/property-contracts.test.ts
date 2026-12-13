// Property contracts for the pure gate/math functions (see
// verification/BeamDecision.tla for the dispatch-level model). Each
// property names the bug class it catches; complements the example-based
// suites (risk.test, entry-gates.test) whose boundaries these generalize.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  evaluatePaperValidation,
  evaluatePerPoolAllocation,
} from "../engine/risk-service.js";
import { evaluateEntryGates, type EntryGateInput } from "../engine/entry-gates.js";
import { safetyPauseBlockReason } from "../engine/autonomous-runtime.js";
import { floorRangeToMinPct } from "../engine/range-floor.js";
import { tickSpacingToFeeTierPct } from "../engine/defillama-service.js";
import { defaultAppConfig, makePool, makeBinArray } from "./helpers.js";
import type {
  AutonomousTokenMode,
  PoolMetrics,
  Position,
  SafetyPauseRecord,
  SignalWeights,
} from "../engine/types.js";

const NUM_RUNS = 200;
const POOL = "TestPool111111111111111111111111111111111111";

function makePosition(currentValueUsd: number, poolAddress = POOL): Position {
  return {
    id: "pos-1",
    poolAddress,
    poolName: "Test",
    lowerBinId: 4990,
    upperBinId: 5010,
    liquidityShares: 1n,
    depositedUsd: currentValueUsd,
    currentValueUsd,
    unrealizedPnlUsd: 0,
    feesEarnedUsd: 0,
    openedAt: 0,
  };
}

// ─── Per-pool allocation: caps can never be rounded past, deposits never dust ──

describe("property: evaluatePerPoolAllocation", () => {
  const arb = fc.record({
    proposedDepositUsd: fc.double({ min: 0, max: 1e6, noNaN: true }),
    portfolioValueUsd: fc.double({ min: 0, max: 1e7, noNaN: true }),
    maxPerPoolAllocationPct: fc.double({ min: 0, max: 1, noNaN: true }),
    maxOpenPositions: fc.integer({ min: 1, max: 10 }),
    maxPositionsPerPool: fc.integer({ min: 1, max: 3 }),
    poolValues: fc.array(fc.double({ min: 0, max: 1e6, noNaN: true }), { maxLength: 3 }),
    otherValues: fc.array(fc.double({ min: 0, max: 1e6, noNaN: true }), { maxLength: 2 }),
  });

  it("approved => 0 < adjusted <= proposed and pool exposure stays within cap", () => {
    fc.assert(
      fc.property(arb, (v) => {
        const openPositions = [
          ...v.poolValues.map((val) => makePosition(val)),
          ...v.otherValues.map((val) => makePosition(val, "OtherPool")),
        ];
        const result = evaluatePerPoolAllocation({
          proposedDepositUsd: v.proposedDepositUsd,
          portfolioValueUsd: v.portfolioValueUsd,
          openPositions,
          maxPerPoolAllocationPct: v.maxPerPoolAllocationPct,
          maxOpenPositions: v.maxOpenPositions,
          poolAddress: POOL,
          maxPositionsPerPool: v.maxPositionsPerPool,
        });
        const existing = v.poolValues.reduce((s, x) => s + x, 0);
        const cap = Math.max(v.portfolioValueUsd * v.maxPerPoolAllocationPct, 0);
        if (result.approved) {
          expect(result.adjustedDepositUsd).toBeGreaterThan(0);
          expect(Number.isFinite(result.adjustedDepositUsd)).toBe(true);
          expect(result.adjustedDepositUsd).toBeLessThanOrEqual(v.proposedDepositUsd);
          expect(ok(existing + result.adjustedDepositUsd, cap)).toBe(true);
        } else {
          expect(result.adjustedDepositUsd).toBe(0);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("non-finite money inputs are always refused", () => {
    const nonFinite = fc.oneof(
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
    );
    fc.assert(
      fc.property(
        fc.record({
          bad: nonFinite,
          field: fc.constantFrom("proposed", "portfolio", "pct"),
        }),
        ({ bad, field }) => {
          const result = evaluatePerPoolAllocation({
            proposedDepositUsd: field === "proposed" ? bad : 100,
            portfolioValueUsd: field === "portfolio" ? bad : 10_000,
            openPositions: [],
            maxPerPoolAllocationPct: field === "pct" ? bad : 0.3,
            maxOpenPositions: 5,
            poolAddress: POOL,
            maxPositionsPerPool: 2,
          });
          expect(result.approved).toBe(false);
          expect(result.adjustedDepositUsd).toBe(0);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

function ok(lhs: number, cap: number): boolean {
  return lhs <= cap + 1e-9 * Math.max(1, Math.abs(cap));
}

// ─── Paper validation: the live-ENTER gate decision table ─────────────────────

describe("property: evaluatePaperValidation", () => {
  it("approves iff paper mode, enough days, or not enforced (warn only then)", () => {
    const arb = fc.record({
      paperTrading: fc.boolean(),
      enforce: fc.boolean(),
      paperDaysAccumulated: fc.double({ min: -10, max: 100, noNaN: true }),
      minDays: fc.double({ min: -5, max: 30, noNaN: true }),
    });
    fc.assert(
      fc.property(arb, (input) => {
        const result = evaluatePaperValidation(input);
        const shouldApprove =
          input.paperTrading || input.paperDaysAccumulated >= input.minDays || !input.enforce;
        expect(result.approved).toBe(shouldApprove);
        if (!shouldApprove) {
          expect(result.warning).toBeUndefined();
        }
        if (
          result.approved &&
          !input.paperTrading &&
          input.paperDaysAccumulated < input.minDays
        ) {
          // Approved despite insufficient days only via the warn-only path.
          expect(input.enforce).toBe(false);
          expect(result.warning).toBeDefined();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// ─── Safety pause: exhaustive truth table over modes × pause × actions ────────

describe("safetyPauseBlockReason truth table", () => {
  const activePause: SafetyPauseRecord = {
    walletAddress: "0x0000000000000000000000000000000000000001",
    agentInstanceId: "test",
    reason: "daily_drawdown",
    triggeredAt: 1_000,
    resolvedAt: null,
  };
  const resolvedPause: SafetyPauseRecord = { ...activePause, resolvedAt: 2_000 };
  const modes: ReadonlyArray<AutonomousTokenMode | undefined> = [
    undefined,
    "off",
    "canary",
    "live",
    "shadow",
  ];
  const pauses: ReadonlyArray<SafetyPauseRecord | null> = [null, activePause, resolvedPause];
  const actions = ["HOLD", "ENTER", "REBALANCE", "EXIT"] as const;

  it("blocks ENTER/REBALANCE iff pause is active and mode is not shadow", () => {
    for (const mode of modes) {
      for (const pause of pauses) {
        for (const action of actions) {
          const blocked =
            mode !== "shadow" &&
            pause !== null &&
            pause.resolvedAt === null &&
            (action === "ENTER" || action === "REBALANCE");
          const reason = safetyPauseBlockReason(mode, pause, action);
          if (blocked) {
            expect(reason).toContain("daily_drawdown");
          } else {
            expect(reason).toBeNull();
          }
        }
      }
    }
  });
});

// ─── Entry gates: verdict coherence under fuzzed inputs ───────────────────────

const WEIGHTS: SignalWeights = {
  feeIlRatio: 1,
  volumeAuthenticity: 1,
  binUtilization: 1,
  tvlUsd: 1,
  tvlVelocity: 1,
  updatedAt: 0,
};

function gateInput(overrides: Partial<EntryGateInput> = {}): EntryGateInput {
  const pool = makePool({ tvlUsd: 5_000_000, fees24hUsd: 3_000 });
  const metrics: PoolMetrics = {
    pool,
    binArray: makeBinArray(),
    tvlVelocity: 0.01,
    feeIlRatio: 3,
    volumeAuthenticity: 0.95,
    binUtilization: 0.6,
    volumeAuthenticityKnown: true,
    feeIlRatioKnown: true,
    binUtilizationKnown: true,
    farmAprPct: null,
  };
  return {
    config: defaultAppConfig({
      ilProtectionEnabled: true,
      enterRoundTripGasUsd: 0.15,
      enterMin7dFeeOverGas: 1,
    }),
    poolAddress: pool.address,
    poolTvlUsd: pool.tvlUsd,
    poolFees24hUsd: pool.fees24hUsd,
    metrics,
    feeIlRatio: 3,
    volumeAuth: 0.95,
    binUtilization: 0.6,
    signalWeights: WEIGHTS,
    minFeeIlRatio: 1.2,
    volumeAuthThreshold: 0.7,
    proposedSizeUsd: 500,
    portfolioValueUsd: 10_000,
    openPositions: [],
    ownBookOpenPositions: 0,
    ownBookPoolPositions: 0,
    ...overrides,
  };
}

describe("property: evaluateEntryGates verdict coherence", () => {
  it("approved => ok code and 0 < size <= proposed; denied => size 0 and non-ok code", () => {
    const arb = fc.record({
      proposedSizeUsd: fc.double({ min: 0, max: 1e5, noNaN: true }),
      portfolioValueUsd: fc.double({ min: 0, max: 1e6, noNaN: true }),
      feeIlRatio: fc.double({ min: 0, max: 20, noNaN: true }),
      extraPositions: fc.array(fc.double({ min: 0, max: 1e4, noNaN: true }), { maxLength: 2 }),
    });
    fc.assert(
      fc.property(arb, (v) => {
        const openPositions = v.extraPositions.map((val) => makePosition(val, "OtherPool"));
        const verdict = evaluateEntryGates(
          gateInput({
            proposedSizeUsd: v.proposedSizeUsd,
            portfolioValueUsd: v.portfolioValueUsd,
            feeIlRatio: v.feeIlRatio,
            openPositions,
            ownBookOpenPositions: openPositions.length,
          }),
        );
        if (verdict.approved) {
          expect(verdict.code).toBe("ok");
          expect(verdict.positionSizeUsd).toBeGreaterThan(0);
          expect(verdict.positionSizeUsd).toBeLessThanOrEqual(v.proposedSizeUsd);
          expect(Number.isFinite(verdict.positionSizeUsd)).toBe(true);
        } else {
          expect(verdict.code).not.toBe("ok");
          expect(verdict.positionSizeUsd).toBe(0);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// ─── Range floor: bounds stay usable ticks inside the Uniswap domain ──────────

describe("property: floorRangeToMinPct", () => {
  it("output bounds are spacing-aligned, ordered, in-domain, and wide enough (or clamped)", () => {
    const arb = fc.record({
      active: fc.oneof(
        fc.constantFrom(-887272, 887272, 0),
        fc.integer({ min: -887272, max: 887272 }),
      ),
      binStep: fc.constantFrom(1, 10, 60, 200),
      loOffset: fc.integer({ min: -5000, max: -1 }),
      hiOffset: fc.integer({ min: 1, max: 5000 }),
      minFullRangePct: fc.double({ min: 0, max: 2, noNaN: true }),
    });
    fc.assert(
      fc.property(arb, (v) => {
        const lower = v.active + v.loOffset;
        const upper = v.active + v.hiOffset;
        const out = floorRangeToMinPct(v.active, v.binStep, lower, upper, v.minFullRangePct);
        expect(Number.isInteger(out.lowerBinId)).toBe(true);
        expect(Number.isInteger(out.upperBinId)).toBe(true);
        // The Uniswap Position ctor rejects unaligned ticks (TICK_LOWER):
        // bounds must remain on the spacing grid, domain clamps included.
        expect(Math.abs(out.lowerBinId % v.binStep)).toBe(0);
        expect(Math.abs(out.upperBinId % v.binStep)).toBe(0);
        expect(out.lowerBinId).toBeLessThan(out.upperBinId);
        expect(out.lowerBinId).toBeGreaterThanOrEqual(-887272);
        expect(out.upperBinId).toBeLessThanOrEqual(887272);
        const widthPct = (1.0001 ** (out.upperBinId - out.lowerBinId) - 1) * 100;
        const clamped =
          out.lowerBinId <= -887272 + v.binStep || out.upperBinId >= 887272 - v.binStep;
        if (!clamped) {
          expect(widthPct).toBeGreaterThanOrEqual(v.minFullRangePct - 1e-9);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// ─── Fee tiers: exhaustive spacing table, unknown spacing never guessed ───────

describe("tickSpacingToFeeTierPct", () => {
  it("maps exactly {1,10,60,200} and returns null for every other spacing", () => {
    const table = new Map<number, number>([
      [1, 0.01],
      [10, 0.05],
      [60, 0.3],
      [200, 1],
    ]);
    for (let spacing = -5; spacing <= 600; spacing++) {
      expect(tickSpacingToFeeTierPct(spacing)).toBe(table.get(spacing) ?? null);
    }
  });
});
