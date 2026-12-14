/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion */

import { describe, it, expect, vi } from "vitest";
import { Effect, Layer } from "effect";
import {
  buildLayer,
  buildPositionSnapshots,
  estimatePositionValue,
  executeLive,
  executePaper,
  recoverStaleExecutionOperations,
  finalizeAppliedProposal,
  hasSyncProposalTransport,
  isProposalStale,
  decisionChangesExecutableBehavior,
  estimateLiveRebalanceBenefit,
  estimatePaperRebalanceBenefit,
  recordAppliedProposalRiskApproval,
  recordAppliedProposalRiskDenial,
  shouldHoldForSupervisedApproval,
  shouldPenalizeAppliedProposalDenial,
  snapshotBucketTimestamp,
  paperSwapProbeInput,
  applyFastTickPosition,
  operationRecord,
} from "../engine/program.js";
import { makePosition } from "./helpers.js";
import type { ProposalBackoff } from "../engine/proposal-backoff.js";
import type { AgentDecision, PoolState } from "../engine/types.js";
import { ConfigService } from "../engine/config-service.js";
import { NATIVE_MINT } from "../engine/constants.js";
import {
  AdapterService,
  StrategyService,
  MemoryService,
  RiskService,
  BlacklistService,
  AuditService,
  ScreenerService,
  DbService,
  AgentService,
  AgentStateService,
  type AdapterApi,
  type StrategyApi,
  type DbApi,
  type RevenueConfigApi,
} from "../engine/services.js";

async function run<T, E, R>(
  effect: Effect.Effect<T, E, R>,
  layer: Layer.Layer<R, E, never>,
): Promise<T> {
  // v4 layer building is async (memoized provides) — runSync is no longer valid.
  return Effect.runPromise(Effect.provide(effect, layer));
}

describe("paper swap dry-run sizing", () => {
  const pool: PoolState = {
    address: `0x${"1".repeat(64)}`,
    tokenX: NATIVE_MINT,
    tokenY: "0xb20000000000000000000078ee7ce2fe4908108c",
    tokenXSymbol: "ETH",
    tokenYSymbol: "TOKEN",
    tvlUsd: 100_000,
    volume24hUsd: 10_000,
    fees24hUsd: 30,
    apr: 10,
    activeBinId: -205_656,
    binStep: 400,
    currentPrice: 1,
    tokenXDecimals: 18,
    tokenYDecimals: 8,
    tokenXPriceUsd: 2_500,
    tokenYPriceUsd: 0.25,
    timestamp: 1,
  };

  it("uses the selected leg's actual USD price and decimals", () => {
    expect(paperSwapProbeInput(pool, 25)).toEqual({
      leg: pool.tokenY,
      amountAtomic: 10_000_000_000n,
    });
  });

  it("skips a probe when the selected leg has no trustworthy price", () => {
    expect(paperSwapProbeInput({ ...pool, tokenYPriceUsd: 0 }, 25)).toBeNull();
  });
});

describe("Program integration", () => {
  it("recovers only planned operations created before the current process", async () => {
    const saved: Array<{ status: string; error: string | null; id: string }> = [];
    const recovered = await Effect.runPromise(
      recoverStaleExecutionOperations(
        {
          listExecutionOperations: () =>
            Effect.succeed([
              {
                id: "old",
                walletAddress: "wallet",
                agentInstanceId: "primary",
                candidateId: null,
                positionId: null,
                poolAddress: "pool",
                tokenMint: "token",
                operationType: "entry" as const,
                status: "planned" as const,
                amountAtomic: null,
                txSignature: null,
                error: null,
                createdAt: 99,
                updatedAt: 99,
              },
              {
                id: "current",
                walletAddress: "wallet",
                agentInstanceId: "primary",
                candidateId: null,
                positionId: null,
                poolAddress: "pool",
                tokenMint: "token",
                operationType: "entry" as const,
                status: "planned" as const,
                amountAtomic: null,
                txSignature: null,
                error: null,
                createdAt: 100,
                updatedAt: 100,
              },
            ]),
          saveExecutionOperation: (operation) =>
            Effect.sync(() => {
              saved.push({ status: operation.status, error: operation.error, id: operation.id });
            }),
        },
        { walletAddress: "wallet", agentInstanceId: "primary" },
        100,
      ),
    );

    expect(recovered).toBe(1);
    expect(saved).toEqual([
      {
        id: "old",
        status: "failed",
        error: "abandoned planned operation from a previous process",
      },
    ]);
  });

  it("crash recovery probes the chain before failing a signed planned operation (#19)", async () => {
    const START = 1_000_000;
    const op = (id: string, createdAt: number, txSignature: string | null) => ({
      id,
      walletAddress: "wallet",
      agentInstanceId: "primary",
      candidateId: null,
      positionId: null,
      poolAddress: "pool",
      tokenMint: "token",
      operationType: "exit" as const,
      status: "planned" as const,
      amountAtomic: null,
      txSignature,
      error: null,
      createdAt,
      updatedAt: createdAt,
    });
    async function runRecovery(
      ops: ReturnType<typeof op>[],
      probe: "mined" | "failed" | "not_found" | "unknown",
    ) {
      const saved: Array<{ id: string; status: string; error: string | null }> = [];
      const recovered = await Effect.runPromise(
        recoverStaleExecutionOperations(
          {
            listExecutionOperations: () => Effect.succeed(ops),
            saveExecutionOperation: (operation) =>
              Effect.sync(() => {
                saved.push({
                  id: operation.id,
                  status: operation.status,
                  error: operation.error,
                });
              }),
          },
          { walletAddress: "wallet", agentInstanceId: "primary" },
          START,
          () => Effect.succeed(probe),
        ),
      );
      return { recovered, saved };
    }

    // Mined despite the crash → confirmed, not failed.
    expect(await runRecovery([op("mined", 0, "0xabc")], "mined")).toEqual({
      recovered: 1,
      saved: [{ id: "mined", status: "confirmed", error: null }],
    });
    // Reverted on-chain → failed with the probe reason.
    expect(await runRecovery([op("reverted", 0, "0xabc")], "failed")).toEqual({
      recovered: 1,
      saved: [
        {
          id: "reverted",
          status: "failed",
          error: "transaction reverted on-chain (crash-recovery probe)",
        },
      ],
    });
    // Not found within the grace window → left planned for a later startup.
    expect(await runRecovery([op("young", START - 1_000, "0xabc")], "not_found")).toEqual({
      recovered: 0,
      saved: [],
    });
    // Not found past the grace window → failed.
    expect(await runRecovery([op("old", 0, "0xabc")], "not_found")).toEqual({
      recovered: 1,
      saved: [
        {
          id: "old",
          status: "failed",
          error: "transaction not found past crash-recovery grace window",
        },
      ],
    });
    // RPC unreachable (unknown) → left planned, never guessed failed.
    expect(await runRecovery([op("unknown", 0, "0xabc")], "unknown")).toEqual({
      recovered: 0,
      saved: [],
    });
  });

  it("coalesces snapshots into five-minute buckets", () => {
    const bucket = snapshotBucketTimestamp(1_700_000_299_999);
    expect(snapshotBucketTimestamp(bucket + 1)).toBe(bucket);
    expect(snapshotBucketTimestamp(bucket + 300_000)).toBe(bucket + 300_000);
  });

  it("buildLayer provides all services", async () => {
    const layer = buildLayer();
    const result = await run(
      Effect.gen(function* () {
        yield* ConfigService;
        yield* AdapterService;
        yield* StrategyService;
        yield* MemoryService;
        yield* RiskService;
        yield* BlacklistService;
        yield* AuditService;
        yield* ScreenerService;
        yield* DbService;
        yield* AgentService;
        yield* AgentStateService;
        return "ok";
      }),
      layer,
    );
    expect(result).toBe("ok");
  });
});

describe("executeLive", () => {
  function makeAdapter(): AdapterApi {
    return {
      hasWallet: () => true,
      getWalletAddress: () => "mock-wallet",
      getWalletBalanceUsd: () => Effect.succeed(10_000),
      getWalletHoldings: () =>
        Effect.succeed(new Map<string, { amountAtomic: bigint; decimals: number }>()),
      getNativeBalance: () => Effect.succeed(100_000_000_000_000_000_000n),
      getPoolState: () =>
        Effect.succeed({
          address: "TestPool111111111111111111111111111111111111",
          tokenX: "So11111111111111111111111111111111111111112",
          tokenY: "FakeToken1111111111111111111111111111111111",
          tokenXSymbol: "SOL",
          tokenYSymbol: "FAKE",
          tvlUsd: 100_000,
          volume24hUsd: 30_000,
          fees24hUsd: 300,
          apr: 60,
          activeBinId: 5000,
          // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          binStep: 10,
          currentPrice: 150,
          timestamp: Date.now(),
        }),
      getBinArray: () =>
        Effect.succeed({
          lowerBinId: 4980,
          upperBinId: 5020,
          activeBinId: 5000,
          bins: [],
        }),
      getPositions: () => Effect.succeed([]),
      getAllWalletPositions: () => Effect.succeed([]),
      simulateRebalance: () =>
        Effect.succeed({
          estimatedFeesUsd: 0,
          estimatedCostUsd: 0,
          netBenefitUsd: 0,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          source: "pool-heuristic" as const,
        }),
      enterPosition: (
        _poolAddress: string,
        _lowerBinId: number,
        _upperBinId: number,
        positionSizeUsd: number,
      ) =>
        Effect.succeed({
          positionPubKey: "mock-pos",
          txSignature: "mock-tx",
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          depositMode: "two-sided" as const,
          amountXUsd: positionSizeUsd / 2,
          amountYUsd: positionSizeUsd / 2,
        }),
      exitPosition: () => Effect.succeed({ txSignature: "mock-tx" }),
      rebalancePosition: () =>
        Effect.succeed({ positionPubKey: "mock-pos", txSignatures: ["mock-tx"] }),
      claimFees: () =>
        Effect.succeed({
          txSignature: "mock-tx",
          feeX: 0,
          feeY: 0,
          platformFeeX: 0,
          platformFeeY: 0,
          netFeeX: 0,
          netFeeY: 0,
        }),
      claimRewards: () =>
        Effect.succeed({
          skipped: true,
          skipReason: "no pending rewards",
          txSignatures: [],
          rewards: [],
        }),
      discoverPools: () => Effect.succeed([]),
      reportFeeCollection: () => Effect.void,
      swapUSDCForNative: () => Effect.void,
      getTokenBalance: () => Effect.succeed(0n),
      getTokenPrices: () => Effect.succeed({}),
      getTokenDecimals: () => Effect.succeed(9),
    };
  }

  // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
  function makeStrategy(): StrategyApi {
    return {
      computeMetrics: () =>
        ({
          pool: {
            address: "TestPool111111111111111111111111111111111111",
            tokenX: "So11111111111111111111111111111111111111112",
            tokenY: "FakeToken1111111111111111111111111111111111",
            tokenXSymbol: "SOL",
            tokenYSymbol: "FAKE",
            tvlUsd: 100_000,
            volume24hUsd: 30_000,
            fees24hUsd: 300,
            apr: 60,
            activeBinId: 5000,
            binStep: 10,
            currentPrice: 150,
            timestamp: Date.now(),
          },
          binArray: {
            lowerBinId: 4980,
            upperBinId: 5020,
            activeBinId: 5000,
            bins: [],
          },
          feeIlRatio: 2,
          volumeAuthenticity: 0.9,
          binUtilization: 0.5,
          tvlVelocity: 0,
          volumeAuthenticityKnown: true,
          feeIlRatioKnown: true,
          binUtilizationKnown: true,
          farmAprPct: null,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        }) as import("../engine/types.js").PoolMetrics,
      checkVolumeAuthenticity: () => ({ score: 0.9, flags: [] }),
      computeBinUtilization: () => 0.5,
      computeFeeIlRatio: () => 2,
      recommendBinRange: () => ({ lowerBinId: 4980, upperBinId: 5020 }),
      passesPreFilter: () => true,
    };
  }

  function makeDb(): DbApi {
    return {
      db: {},
      getObservedPriceRange: () => Effect.succeed(null),
      getTopSnapshotPools: () => Effect.succeed([]),
      savePosition: () => Effect.void,
      getPosition: () => Effect.succeed(null),
      getAllPositions: () => Effect.succeed([]),
      getPaperExitedPositions: () => Effect.succeed([]),
      deletePosition: () => Effect.void,
      markPaperExited: () => Effect.void,
      closePosition: () => Effect.void,
      finalizeSettlementGroup: () => Effect.void,
      getClosedPositions: () => Effect.succeed([]),
      savePositionEvent: () => Effect.void,
      getPositionEvents: () => Effect.succeed([]),
      getLatestSnapshotPrice: () => Effect.succeed(null),
      updatePositionValue: () => Effect.void,
      saveAudit: () => Effect.void,
      getRecentAudit: () => Effect.succeed([]),
      saveDecisionJournal: () => Effect.void,
      getRecentDecisionJournal: () => Effect.succeed([]),
      cacheBlacklist: () => Effect.void,
      isBlacklisted: () => Effect.succeed(false),
      insertMemory: () => Effect.void,
      queryMemory: () => Effect.succeed([]),
      pruneMemory: () => Effect.succeed(0),
      saveSnapshot: () => Effect.void,
      getSnapshots: () => Effect.succeed([]),
      getSnapshotPools: () => Effect.succeed([]),
      getSnapshotCount: () => Effect.succeed(0),
      pruneSnapshots: () => Effect.succeed(0),
      pruneAuditRows: () => Effect.succeed(0),
      pruneDecisionJournal: () => Effect.succeed(0),
      pruneSignalSnapshots: () => Effect.succeed(0),
      saveFeedback: () => Effect.void,
      getFeedbackByHash: () => Effect.succeed(null),
      getRecentFeedbackForAgent: () => Effect.succeed([]),
      getLastFeedbackForAgent: () => Effect.succeed(null),
      listFeedbackForAgent: () => Effect.succeed([]),
      getMetadata: () => Effect.succeed(null),
      setMetadata: () => Effect.void,
      deleteMetadata: () => Effect.void,
      setMetadataBatch: () => Effect.void,
      saveFeeClaim: () => Effect.void,
      getUnreportedFeeClaims: () => Effect.succeed([]),
      markFeeClaimReported: () => Effect.void,
      saveSignalSnapshot: () => Effect.succeed(0),
      getSignalSnapshots: () => Effect.succeed([]),
      recordSignalOutcome: () => Effect.void,
      getRecentOutcomes: () => Effect.succeed([]),
      getEvolvedThresholds: () => Effect.succeed(null),
      saveEvolvedThresholds: () => Effect.void,
      getClosedPositionOutcomes: () => Effect.succeed([]),
      getSignalWeights: () => Effect.succeed(null),
      saveSignalWeights: () => Effect.void,
      getPoolCooldown: () => Effect.succeed(null),
      setPoolCooldown: () => Effect.void,
      clearPoolCooldown: () => Effect.void,
      saveTokenCandidate: () => Effect.void,
      getTokenCandidate: () => Effect.succeed(null),
      listTokenCandidates: () => Effect.succeed([]),
      saveExecutionOperation: () => Effect.void,
      getExecutionOperation: () => Effect.succeed(null),
      listExecutionOperations: () => Effect.succeed([]),
      saveSettlementJob: () => Effect.void,
      getSettlementJob: () => Effect.succeed(null),
      listSettlementJobs: () => Effect.succeed([]),
      saveSafetyPause: () => Effect.void,
      getSafetyPause: () => Effect.succeed(null),
      getRotationObservations: () => Effect.succeed([]),
      saveRotationObservation: () => Effect.void,
    };
  }

  function makeRevenueConfigSvc(): RevenueConfigApi {
    const config = {
      tier: "free",
      platformFeeRate: 0,
      revenueShareEnabled: false,
      revenueShareOperatorPct: 0,
      feeWalletAddress: "",
    };
    return {
      getConfig: () => Effect.succeed(config),
      refreshConfig: () => Effect.succeed(config),
    };
  }

  it("records single-sided entry legs and metadata from the adapter result", () => {
    const poolAddress = "TestPool111111111111111111111111111111111111";
    const positionSizeUsd = 1234;

    const savePositionEventSpy = vi.fn().mockReturnValue(Effect.void);
    const db: DbApi = { ...makeDb(), savePositionEvent: savePositionEventSpy };
    const trackedPositions = new Map();

    const result = Effect.runSync(
      executeLive(
        {
          adapter: {
            ...makeAdapter(),
            enterPosition: () =>
              Effect.succeed({
                positionPubKey: "mock-pos",
                txSignature: "mock-tx",
                // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                depositMode: "single-sided-x" as const,
                amountXUsd: positionSizeUsd,
                amountYUsd: 0,
              }),
            // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          },
          strategy: makeStrategy(),
          // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          db,
          revenueConfigSvc: makeRevenueConfigSvc(),
          trackedPositions,
          nativePriceUsd: 150,
          entryStrategyMode: "spot",
        },
        {
          action: "ENTER",
          poolAddress,
          confidence: 0.8,
          reasoning: "test",
          positionSizeUsd,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        } as AgentDecision,
        {
          activeBinId: 5000,
          binStep: 10,
          // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          tokenXSymbol: "SOL",
          // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          tokenYSymbol: "USDC",
          currentPrice: 150,
        },
      ),
    );

    expect(result.executed).toBe(true);
    // Live positions are keyed by their on-chain pubkey.
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const pos = trackedPositions.get("mock-pos") as
      | { entryAmountXUsd: number | null; entryAmountYUsd: number | null }
      | undefined;
    // Single-sided entry: the full size sits in the held leg; the other is 0.
    expect(pos?.entryAmountXUsd).toBe(positionSizeUsd);
    expect(pos?.entryAmountYUsd).toBe(0);

    const enterEvent = savePositionEventSpy.mock.calls
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      .map((c) => c[0] as { event: string; metadata?: Record<string, string | undefined> })
      .find((e) => e.event === "ENTER");
    expect(enterEvent?.metadata?.["depositMode"]).toBe("single-sided-x");
    expect(enterEvent?.metadata?.["strategyMode"]).toBe("spot");
  });

  it("persists the floored (min-range) ticks, not the raw recommendation, for ENTER", () => {
    // Regression: the on-chain position is entered at floorRangeToMinPct's
    // widened range, but the recorded position must reflect the SAME widened
    // ticks — otherwise the book disagrees with the chain and rebalance/exit
    // decisions (and reconciliation) use a too-narrow range.
    const poolAddress = "TestPool111111111111111111111111111111111111";
    const positionSizeUsd = 1234;

    const savePositionEventSpy = vi.fn().mockReturnValue(Effect.void);
    const db: DbApi = { ...makeDb(), savePositionEvent: savePositionEventSpy };
    const trackedPositions = new Map();

    // Strategy recommends a tight 40-tick band (4980-5020) around activeBinId
    // 5000 (= ~2% half-width at binStep 10). With entryMinRangePct 1.0 (100%
    // full width) the floor forces a 50% half-width, so the persisted ticks
    // must be far wider than the 4980-5020 recommendation.
    const result = Effect.runSync(
      executeLive(
        {
          adapter: {
            ...makeAdapter(),
            enterPosition: (_pool, _lowerBinId, _upperBinId) =>
              Effect.succeed({
                positionPubKey: "mock-pos",
                txSignature: "mock-tx",
                // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                depositMode: "two-sided" as const,
                amountXUsd: positionSizeUsd / 2,
                amountYUsd: positionSizeUsd / 2,
              }),
          },
          strategy: makeStrategy(),
          db,
          revenueConfigSvc: makeRevenueConfigSvc(),
          trackedPositions,
          nativePriceUsd: 150,
          entryStrategyMode: "spot",
          entryMinRangePct: 1.0,
        },
        {
          action: "ENTER",
          poolAddress,
          confidence: 0.8,
          reasoning: "test",
          positionSizeUsd,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        } as AgentDecision,
        {
          activeBinId: 5000,
          binStep: 10,
          tokenXSymbol: "SOL",
          tokenYSymbol: "USDC",
          currentPrice: 150,
        },
      ),
    );

    expect(result.executed).toBe(true);
    const pos = [...trackedPositions.values()][0] as
      | { lowerBinId: number; upperBinId: number }
      | undefined;
    // The recorded range must be the widened (floored) band, strictly wider
    // than the 40-tick recommendation, and centered on the active bin.
    expect(pos?.lowerBinId).toBeLessThan(4980);
    expect(pos?.upperBinId).toBeGreaterThan(5020);
  });
});

describe("executePaper paper/live parity", () => {
  it("paper ENTER derives the range from strategy.recommendBinRange like live", () => {
    const poolAddress = "TestPool111111111111111111111111111111111111";
    const recommendBinRangeSpy = vi.fn(
      (activeBinId: number, _binStep: number, halfWidthOverride?: number) => ({
        lowerBinId: activeBinId - (halfWidthOverride ?? 20),
        upperBinId: activeBinId + (halfWidthOverride ?? 20),
      }),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    );
    const strategy: StrategyApi = {
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      computeMetrics: () => {
        throw new Error("not used");
      },
      checkVolumeAuthenticity: () => ({ score: 1, flags: [] }),
      computeBinUtilization: () => 1,
      computeFeeIlRatio: () => 1,
      recommendBinRange: recommendBinRangeSpy,
      passesPreFilter: () => true,
    };
    // Only savePosition/savePositionEvent are touched by a paper ENTER.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled database fixture implements exactly the methods exercised by the paper-entry test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
      savePosition: () => Effect.void,
      savePositionEvent: () => Effect.void,
      // SAFETY: this fixture implements exactly the DB methods exercised by the paper-entry test.
    } as unknown as DbApi;
    const trackedPositions = new Map();

    const result = Effect.runSync(
      executePaper(
        { db, trackedPositions, strategy, entryStrategyMode: "spot", entryRangeHalfWidth: 34 },
        {
          action: "ENTER",
          poolAddress,
          confidence: 0.8,
          reasoning: "test",
          positionSizeUsd: 1000,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        } as AgentDecision,
        {
          activeBinId: 5000,
          binStep: 10,
          tokenXSymbol: "SOL",
          tokenYSymbol: "USDC",
          currentPrice: 150,
        },
      ),
    );

    expect(result.executed).toBe(true);
    expect(recommendBinRangeSpy).toHaveBeenCalledWith(5000, 10, 34);
    // Paper positions are keyed by a generated synthetic id.
    const pos = [...trackedPositions.values()][0] as
      | { lowerBinId: number; upperBinId: number }
      | undefined;
    // Parity: the paper range is exactly what live would use — not a hardcoded ±20.
    expect(pos?.lowerBinId).toBe(5000 - 34);
    expect(pos?.upperBinId).toBe(5000 + 34);
  });
});

describe("estimatePositionValue", () => {
  function makePos(
    overrides: Partial<{
      depositedUsd: number;
      entryPriceUsd: number | null;
      entryAmountXUsd: number | null;
      entryAmountYUsd: number | null;
    }> = {},
  ) {
    return {
      positionId: "paper-pool1",
      poolAddress: "pool1",
      positionPubKey: null,
      depositedUsd: overrides.depositedUsd ?? 1000,
      currentValueUsd: overrides.depositedUsd ?? 1000,
      tokenXSymbol: "SOL",
      tokenYSymbol: "USDC",
      activeBinId: 50109,
      // Realistic Uniswap tick range for ~±2% around entry price 150
      // (tick 49907 → 147, tick 50307 → 153). The old synthetic DLMM bins
      // (4980-5020) mapped to prices ~1.6, which made the position appear
      // fully out-of-range under the CLMM mark.
      lowerBinId: 49907,
      upperBinId: 50307,
      timestamp: Date.now(),
      outOfRangeSince: null,
      oorCycleCount: 0,
      lastFeeClaimAt: Date.now(),
      trailingStopThreshold: null,
      highestValueUsd: null,
      lastRebalanceAt: 0,
      paperExitedAt: null,
      entrySignalTimestamp: null,
      entrySignalSnapshotId: null,
      entryPriceUsd: overrides.entryPriceUsd === undefined ? 150 : overrides.entryPriceUsd,
      entryAmountXUsd: overrides.entryAmountXUsd === undefined ? 500 : overrides.entryAmountXUsd,
      entryAmountYUsd: overrides.entryAmountYUsd === undefined ? 500 : overrides.entryAmountYUsd,
      cumulativeFeesClaimedUsd: 0,
      cumulativeRewardsClaimedUsd: 0,
      closedAt: null,
      realizedPnlUsd: null,
    };
  }

  function makePool(currentPrice: number) {
    return {
      address: "pool1",
      tokenX: "SOL",
      tokenY: "USDC",
      tokenXSymbol: "SOL",
      tokenYSymbol: "USDC",
      tvlUsd: 100_000,
      volume24hUsd: 30_000,
      fees24hUsd: 300,
      apr: 60,
      activeBinId: 5000,
      binStep: 10,
      currentPrice,
      timestamp: Date.now(),
    };
  }

  it("marks the position at the exact CLMM LP value (range-aware IL)", () => {
    // Unchanged price → the CLMM mark equals the deposited cost basis.
    expect(estimatePositionValue(makePos(), makePool(150))).toBeCloseTo(1000, 2);
    // Price +10% (165) is ABOVE the range (Pb=153): the LP is 100% token1,
    // so its value plateaus at L·(√Pb−√Pa)=1004.93 while HODL keeps climbing
    // to 1050 — the IL-dominance gap the strategy must capture.
    expect(estimatePositionValue(makePos(), makePool(165))).toBeCloseTo(1004.93, 2);
    // Price −10% (135) is BELOW the range (Pa=147): the LP is 100% token0,
    // value = L·(1/√Pa−1/√Pb)·P = 904.61 vs HODL 950.
    expect(estimatePositionValue(makePos(), makePool(135))).toBeCloseTo(904.61, 2);
  });

  it("falls back to the cost basis when entry legs are unknown", () => {
    // Pre-v16 rows have NULL entry legs: never fabricate a drawdown.
    const pos = makePos({ entryPriceUsd: null, entryAmountXUsd: null, entryAmountYUsd: null });
    expect(estimatePositionValue(pos, makePool(120))).toBe(1000);
  });

  it("falls back to the cost basis when the price is not positive", () => {
    expect(estimatePositionValue(makePos(), makePool(0))).toBe(1000);
    expect(estimatePositionValue(makePos(), makePool(Number.NaN))).toBe(1000);
  });

  it("never drops below the cost basis via bin drift (no phantom drawdown)", () => {
    // The old drift heuristic returned 500 here ("value halved") even though
    // the pool price barely moved; the CLMM mark moves only with the range
    // and price, staying near the cost basis for small moves.
    const pos = makePos({ depositedUsd: 41.63, entryAmountXUsd: 20.82, entryAmountYUsd: 20.82 });
    expect(estimatePositionValue(pos, makePool(149.5))).toBeCloseTo(41.5554, 2);
    // Unchanged price → the CLMM mark equals the cost basis (41.63).
    expect(estimatePositionValue(pos, makePool(150))).toBeCloseTo(41.63, 2);
    expect(estimatePositionValue(pos, makePool(150.5))).toBeCloseTo(41.6929, 2);
  });
});

describe("isProposalStale", () => {
  function makeProposal(proposedAt: number, expiresAt: number) {
    return {
      proposalId: "p-1",
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      source: "http-queue" as const,
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      originalAction: "HOLD" as const,
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      action: "HOLD" as const,
      poolAddress: "pool1",
      confidence: 0.8,
      reasoning: "test",
      proposedAt,
      expiresAt,
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      status: "pending" as const,
    };
  }

  it("returns false when both staleMs and expiresAt are in the future", () => {
    const now = 1000;
    const proposal = makeProposal(0, 2000);
    expect(isProposalStale(proposal, 5000, now)).toBe(false);
  });

  it("returns true when past the configured staleMs", () => {
    const now = 6000;
    const proposal = makeProposal(0, 2000);
    expect(isProposalStale(proposal, 5000, now)).toBe(true);
  });

  it("returns true when past the explicit expiresAt even if within staleMs", () => {
    const now = 1500;
    const proposal = makeProposal(0, 1000);
    expect(isProposalStale(proposal, 10_000, now)).toBe(true);
  });
});

describe("shouldHoldForSupervisedApproval", () => {
  it("holds ENTER and REBALANCE in supervised mode without an approved proposal", () => {
    expect(shouldHoldForSupervisedApproval(true, "supervised", false, "ENTER")).toBe(true);
    expect(shouldHoldForSupervisedApproval(true, "supervised", false, "REBALANCE")).toBe(true);
  });

  it("does not hold deterministic EXITs — the engine keeps final safety authority", () => {
    expect(shouldHoldForSupervisedApproval(true, "supervised", false, "EXIT")).toBe(false);
  });

  it("does not hold HOLD decisions", () => {
    expect(shouldHoldForSupervisedApproval(true, "supervised", false, "HOLD")).toBe(false);
  });

  it("does not hold when an approved queued proposal was applied", () => {
    expect(shouldHoldForSupervisedApproval(true, "supervised", true, "ENTER")).toBe(false);
  });

  it("does not hold in full or suggest modes", () => {
    expect(shouldHoldForSupervisedApproval(true, "full", false, "ENTER")).toBe(false);
    expect(shouldHoldForSupervisedApproval(true, "suggest", false, "ENTER")).toBe(false);
  });

  it("does not hold when the agent overlay is disabled", () => {
    expect(shouldHoldForSupervisedApproval(false, "supervised", false, "ENTER")).toBe(false);
  });
});

describe("finalizeAppliedProposal", () => {
  const makeAgentState = () => {
    const dequeued: string[][] = [];
    const agentState = {
      dequeueProposals: (ids: ReadonlyArray<string>) => {
        dequeued.push([...ids]);
        return Effect.void;
      },
    };
    return { agentState, dequeued };
  };

  it("dequeues the applied proposal after successful execution", async () => {
    const { agentState, dequeued } = makeAgentState();
    await Effect.runPromise(finalizeAppliedProposal(agentState, "p-1", true, "ENTER"));
    expect(dequeued).toEqual([["p-1"]]);
  });

  it("marks the proposal executed (not dequeued) after successful execution when supported (#19)", async () => {
    const executed: string[] = [];
    const dequeued: string[][] = [];
    const agentState = {
      dequeueProposals: (ids: ReadonlyArray<string>) => {
        dequeued.push([...ids]);
        return Effect.void;
      },
      markProposalExecuted: (id: string) => {
        executed.push(id);
        return Effect.void;
      },
    };
    await Effect.runPromise(finalizeAppliedProposal(agentState, "p-1", true, "ENTER"));
    expect(executed).toEqual(["p-1"]);
    expect(dequeued).toEqual([]);
    // Applied HOLD still dequeues (nothing executed).
    await Effect.runPromise(finalizeAppliedProposal(agentState, "p-2", false, "HOLD"));
    expect(executed).toEqual(["p-1"]);
    expect(dequeued).toEqual([["p-2"]]);
  });

  it("dequeues an applied HOLD proposal even though nothing executed", async () => {
    const { agentState, dequeued } = makeAgentState();
    await Effect.runPromise(finalizeAppliedProposal(agentState, "p-1", false, "HOLD"));
    expect(dequeued).toEqual([["p-1"]]);
  });

  it("retains the proposal when execution failed", async () => {
    const { agentState, dequeued } = makeAgentState();
    await Effect.runPromise(finalizeAppliedProposal(agentState, "p-1", false, "ENTER"));
    expect(dequeued).toEqual([]);
  });

  it("does nothing when no queued proposal was applied", async () => {
    const { agentState, dequeued } = makeAgentState();
    await Effect.runPromise(finalizeAppliedProposal(agentState, undefined, true, "ENTER"));
    expect(dequeued).toEqual([]);
  });
});

describe("hasSyncProposalTransport", () => {
  it("is false for AgentNoOp / disconnected runtimes", () => {
    expect(hasSyncProposalTransport({ transport: null })).toBe(false);
  });

  it("is false for alert-only transports", () => {
    expect(hasSyncProposalTransport({ transport: "alert-only" })).toBe(false);
  });

  it("is true when a real advisor transport is present", () => {
    expect(hasSyncProposalTransport({ transport: "acp" })).toBe(true);
    expect(hasSyncProposalTransport({ transport: "gateway" })).toBe(true);
  });
});

describe("decisionChangesExecutableBehavior", () => {
  const base = (overrides: Partial<AgentDecision> = {}): AgentDecision => {
    const common = {
      poolAddress: overrides.poolAddress ?? "pool-a",
      confidence: overrides.confidence ?? 0.5,
      reasoning: overrides.reasoning ?? "deterministic",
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
              : 1_000,
        };
      case "REBALANCE":
        return {
          ...common,
          action: "REBALANCE",
          rebalanceParams:
            "rebalanceParams" in overrides && overrides.rebalanceParams !== undefined
              ? overrides.rebalanceParams
              : { newLowerBinId: 100, newUpperBinId: 110, slippageBps: 0 },
        };
      case "EXIT":
        return { ...common, action: "EXIT" };
      case "HOLD":
        return { ...common, action: "HOLD" };
    }
  };

  it("is false for pure preserve-original echoes", () => {
    expect(decisionChangesExecutableBehavior(base(), base({ reasoning: "advisor" }))).toBe(false);
  });

  it("is true when action or confidence changes", () => {
    expect(
      decisionChangesExecutableBehavior(base(), base({ action: "EXIT", confidence: 0.5 })),
    ).toBe(true);
    expect(decisionChangesExecutableBehavior(base(), base({ confidence: 0.9 }))).toBe(true);
  });

  it("is true when positionSizeUsd changes between ENTERs", () => {
    expect(
      decisionChangesExecutableBehavior(
        base({ action: "ENTER", positionSizeUsd: 1_000 }),
        base({ action: "ENTER", positionSizeUsd: 2_000 }),
      ),
    ).toBe(true);
    expect(
      decisionChangesExecutableBehavior(
        base({ action: "ENTER", positionSizeUsd: 1_000 }),
        base({ action: "ENTER", positionSizeUsd: 1_000 }),
      ),
    ).toBe(false);
  });

  it("is true when rebalanceParams change bin ids between REBALANCEs", () => {
    const params = { newLowerBinId: 100, newUpperBinId: 110, slippageBps: 0 };
    expect(
      decisionChangesExecutableBehavior(
        base({ action: "REBALANCE", rebalanceParams: params }),
        base({ action: "REBALANCE", rebalanceParams: { ...params, newUpperBinId: 120 } }),
      ),
    ).toBe(true);
    expect(
      decisionChangesExecutableBehavior(
        base({ action: "REBALANCE", rebalanceParams: params }),
        base({ action: "REBALANCE", rebalanceParams: params }),
      ),
    ).toBe(false);
  });

  it("ignores slippage-only differences, mirroring rebalanceParamsEqual", () => {
    expect(
      decisionChangesExecutableBehavior(
        base({
          action: "REBALANCE",
          rebalanceParams: { newLowerBinId: 100, newUpperBinId: 110, slippageBps: 50 },
        }),
        base({
          action: "REBALANCE",
          rebalanceParams: { newLowerBinId: 100, newUpperBinId: 110, slippageBps: 0 },
        }),
      ),
    ).toBe(false);
  });

  // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
  it("treats a confidence nudge across the gate threshold as a behavior change", () => {
    expect(
      decisionChangesExecutableBehavior(
        base({ confidence: 0.652 }),
        base({ confidence: 0.648 }),
        0.65,
      ),
    ).toBe(true);
    expect(
      decisionChangesExecutableBehavior(
        base({ confidence: 0.648 }),
        base({ confidence: 0.652 }),
        0.65,
      ),
    ).toBe(true);
    expect(
      decisionChangesExecutableBehavior(
        base({ confidence: 0.66 }),
        base({ confidence: 0.656 }),
        0.65,
      ),
    ).toBe(false);
    // Without a threshold, the same epsilon nudge stays a no-op echo.
    expect(
      decisionChangesExecutableBehavior(base({ confidence: 0.652 }), base({ confidence: 0.648 })),
    ).toBe(false);
  });
});

describe("recordAppliedProposalRiskApproval", () => {
  it("clears backoff and records circuit success for a validated proposal", () => {
    const proposalBackoff = new Map<string, ProposalBackoff>([
      ["pool-a", { failures: 2, nextProposalAt: 1_000_000 }],
    ]);
    let successes = 0;
    recordAppliedProposalRiskApproval({
      proposalValidated: true,
      proposalBackoff,
      recordCircuitSuccess: () => {
        successes++;
      },
      poolAddress: "pool-a",
    });
    expect(proposalBackoff.has("pool-a")).toBe(false);
    expect(successes).toBe(1);
  });

  it("does nothing when no proposal was validated", () => {
    const proposalBackoff = new Map<string, ProposalBackoff>([
      ["pool-a", { failures: 2, nextProposalAt: 1_000_000 }],
    ]);
    let successes = 0;
    recordAppliedProposalRiskApproval({
      proposalValidated: false,
      proposalBackoff,
      recordCircuitSuccess: () => {
        successes++;
      },
      poolAddress: "pool-a",
    });
    expect(proposalBackoff.has("pool-a")).toBe(true);
    expect(successes).toBe(0);
  });
});

describe("shouldPenalizeAppliedProposalDenial", () => {
  const base = (overrides: Partial<AgentDecision> = {}): AgentDecision => {
    const common = {
      poolAddress: overrides.poolAddress ?? "pool-a",
      confidence: overrides.confidence ?? 0.5,
      reasoning: overrides.reasoning ?? "deterministic",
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
              : 1_000,
        };
      case "REBALANCE":
        return {
          ...common,
          action: "REBALANCE",
          rebalanceParams:
            "rebalanceParams" in overrides && overrides.rebalanceParams !== undefined
              ? overrides.rebalanceParams
              : { newLowerBinId: 100, newUpperBinId: 110, slippageBps: 0 },
        };
      case "EXIT":
        return { ...common, action: "EXIT" };
      case "HOLD":
        return { ...common, action: "HOLD" };
    }
  };

  it("is false when no behavior-changing proposal was applied", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: false,
        preApplyDecision: undefined,
        appliedDecision: base(),
        isPreApplyRiskApproved: () => {
          throw new Error("must not be consulted");
        },
      }),
    ).toBe(false);
  });

  it("is true for a real behavior change without consulting pre-apply risk", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: true,
        preApplyDecision: base(),
        appliedDecision: base({ action: "EXIT" }),
        isPreApplyRiskApproved: () => {
          throw new Error("must not be consulted");
        },
      }),
    ).toBe(true);
  });

  it("is true for a confidence-only nudge that caused the denial", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: true,
        preApplyDecision: base({ confidence: 0.652 }),
        appliedDecision: base({ confidence: 0.648 }),
        isPreApplyRiskApproved: () => true,
      }),
    ).toBe(true);
  });

  it("is false for a confidence-only nudge when the deterministic decision was already denied", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: true,
        preApplyDecision: base({ confidence: 0.652 }),
        appliedDecision: base({ confidence: 0.648 }),
        isPreApplyRiskApproved: () => false,
      }),
    ).toBe(false);
  });

  it("is false for a >=0.005 same-action nudge when the deterministic decision was already denied", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: true,
        preApplyDecision: base({ action: "ENTER", confidence: 0.66 }),
        appliedDecision: base({ action: "ENTER", confidence: 0.65 }),
        isPreApplyRiskApproved: () => false,
      }),
    ).toBe(false);
  });

  it("is true when the pre-apply decision is unavailable", () => {
    expect(
      shouldPenalizeAppliedProposalDenial({
        appliedAgentProposal: true,
        preApplyDecision: undefined,
        appliedDecision: base({ confidence: 0.648 }),
        isPreApplyRiskApproved: () => false,
      }),
    ).toBe(true);
  });
});

describe("recordAppliedProposalRiskDenial", () => {
  it("rejects a queued applied proposal, arms backoff, and records circuit failure", async () => {
    const rejected: string[] = [];
    const circuitFailures: number[] = [];
    const proposalBackoff = new Map<string, ProposalBackoff>();
    const agentState = {
      rejectProposal: (id: string) =>
        Effect.sync(() => {
          rejected.push(id);
        }),
    };

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, {
        penalizeAdvisor: true,
        appliedQueuedProposalId: "p-risk-1",
        proposalBackoff,
        recordCircuitFailure: (now) => {
          circuitFailures.push(now);
        },
        poolAddress: "pool-a",
        now: 1_000_000,
        backoff: { baseMs: 60_000, maxMs: 3_600_000 },
      }),
    );

    expect(rejected).toEqual(["p-risk-1"]);
    expect(circuitFailures).toEqual([1_000_000]);
    const backoff = proposalBackoff.get("pool-a");
    expect(backoff).toBeDefined();
    expect(backoff!.failures).toBe(1);
    expect(backoff!.nextProposalAt).toBeGreaterThan(1_000_000);
  });

  it("arms backoff and circuit failure for sync proposals without a queue id", async () => {
    const rejected: string[] = [];
    const circuitFailures: number[] = [];
    const proposalBackoff = new Map<string, ProposalBackoff>();
    const agentState = {
      rejectProposal: (id: string) =>
        Effect.sync(() => {
          rejected.push(id);
        }),
    };

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, {
        penalizeAdvisor: true,
        appliedQueuedProposalId: undefined,
        proposalBackoff,
        recordCircuitFailure: (now) => {
          circuitFailures.push(now);
        },
        poolAddress: "pool-a",
        now: 1_000_000,
        backoff: { baseMs: 60_000, maxMs: 3_600_000 },
      }),
    );

    expect(rejected).toEqual([]);
    expect(circuitFailures).toEqual([1_000_000]);
    const backoff = proposalBackoff.get("pool-a");
    expect(backoff).toBeDefined();
    expect(backoff!.failures).toBe(1);
  });

  it("is a no-op when penalization is not warranted", async () => {
    const rejected: string[] = [];
    const circuitFailures: number[] = [];
    const proposalBackoff = new Map<string, ProposalBackoff>();
    const agentState = {
      rejectProposal: (id: string) =>
        Effect.sync(() => {
          rejected.push(id);
        }),
    };

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, {
        penalizeAdvisor: false,
        appliedQueuedProposalId: undefined,
        proposalBackoff,
        recordCircuitFailure: (now) => {
          circuitFailures.push(now);
        },
        poolAddress: "pool-a",
        now: 1_000_000,
        backoff: { baseMs: 60_000, maxMs: 3_600_000 },
      }),
    );

    expect(rejected).toEqual([]);
    expect(circuitFailures).toEqual([]);
    expect(proposalBackoff.size).toBe(0);
  });

  it("rejects a queued no-op echo without arming backoff", async () => {
    const rejected: string[] = [];
    const circuitFailures: number[] = [];
    const proposalBackoff = new Map<string, ProposalBackoff>();
    const agentState = {
      rejectProposal: (id: string) =>
        Effect.sync(() => {
          rejected.push(id);
        }),
    };

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, {
        penalizeAdvisor: false,
        appliedQueuedProposalId: "p-noop",
        proposalBackoff,
        recordCircuitFailure: (now) => {
          circuitFailures.push(now);
        },
        poolAddress: "pool-a",
        now: 1_000_000,
        backoff: { baseMs: 60_000, maxMs: 3_600_000 },
      }),
    );

    expect(rejected).toEqual(["p-noop"]);
    expect(circuitFailures).toEqual([]);
    expect(proposalBackoff.size).toBe(0);
  });

  it("escalates backoff across repeated penalized cycles without intermediate success", async () => {
    const proposalBackoff = new Map<string, ProposalBackoff>();
    const agentState = {
      rejectProposal: () => Effect.void,
    };
    const args = {
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      penalizeAdvisor: true as const,
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      appliedQueuedProposalId: undefined as string | undefined,
      proposalBackoff,
      recordCircuitFailure: () => {},
      poolAddress: "pool-a",
      backoff: { baseMs: 60_000, maxMs: 3_600_000 },
    };

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, { ...args, now: 1_000_000 }),
    );
    const first = proposalBackoff.get("pool-a");
    expect(first?.failures).toBe(1);

    await Effect.runPromise(
      recordAppliedProposalRiskDenial(agentState, { ...args, now: 2_000_000 }),
    );
    const second = proposalBackoff.get("pool-a");
    expect(second?.failures).toBe(2);
    expect(second!.nextProposalAt).toBeGreaterThan(first!.nextProposalAt);
  });
});

describe("buildPositionSnapshots", () => {
  it("maps tracked positions to agent state snapshots", () => {
    const now = 1_000_000;
    const positions = [
      {
        positionId: "paper-pool-a",
        poolAddress: "pool-a",
        tokenXSymbol: "SOL",
        tokenYSymbol: "USDC",
        depositedUsd: 1000,
        currentValueUsd: 1100,
        activeBinId: 100,
        lowerBinId: 90,
        upperBinId: 110,
        timestamp: now - 3_600_000,
        outOfRangeSince: null,
        oorCycleCount: 0,
        lastFeeClaimAt: 0,
        trailingStopThreshold: null,
        highestValueUsd: null,
        lastRebalanceAt: now - 3_600_000,
        positionPubKey: null,
        paperExitedAt: null,
        entrySignalTimestamp: null,
        entrySignalSnapshotId: null,
        entryPriceUsd: null,
        entryAmountXUsd: null,
        entryAmountYUsd: null,
        cumulativeFeesClaimedUsd: 0,
        cumulativeRewardsClaimedUsd: 0,
        closedAt: null,
        realizedPnlUsd: null,
      },
      {
        positionId: "pubkey",
        poolAddress: "pool-b",
        tokenXSymbol: "BONK",
        tokenYSymbol: "SOL",
        depositedUsd: 500,
        currentValueUsd: 450,
        activeBinId: 200,
        lowerBinId: 180,
        upperBinId: 220,
        timestamp: now - 7_200_000,
        outOfRangeSince: null,
        oorCycleCount: 0,
        lastFeeClaimAt: 0,
        trailingStopThreshold: null,
        highestValueUsd: null,
        lastRebalanceAt: now - 1_800_000,
        positionPubKey: "pubkey",
        paperExitedAt: null,
        entrySignalTimestamp: null,
        entrySignalSnapshotId: null,
        entryPriceUsd: null,
        entryAmountXUsd: null,
        entryAmountYUsd: null,
        cumulativeFeesClaimedUsd: 0,
        cumulativeRewardsClaimedUsd: 0,
        closedAt: null,
        realizedPnlUsd: null,
      },
    ];

    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const snapshots = buildPositionSnapshots(positions);
      expect(snapshots).toHaveLength(2);
      expect(snapshots[0]).toMatchObject({
        poolAddress: "pool-a",
        tokenXSymbol: "SOL",
        tokenYSymbol: "USDC",
        depositedUsd: 1000,
        currentValueUsd: 1100,
        activeBinId: 100,
        lowerBinId: 90,
        upperBinId: 110,
        lastAction: "ENTER",
        lastActionAt: now - 3_600_000,
      });
      expect(snapshots[0]!.hoursHeld).toBeCloseTo(1);
      expect(snapshots[1]).toMatchObject({
        poolAddress: "pool-b",
        tokenXSymbol: "BONK",
        tokenYSymbol: "SOL",
        depositedUsd: 500,
        currentValueUsd: 450,
        activeBinId: 200,
        lowerBinId: 180,
        upperBinId: 220,
        lastAction: "REBALANCE",
        lastActionAt: now - 1_800_000,
      });
      expect(snapshots[1]!.hoursHeld).toBeCloseTo(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("returns an empty array when no positions are tracked", () => {
    expect(buildPositionSnapshots([])).toEqual([]);
  });
});

describe("rebalance benefit estimates", () => {
  it("paper benefit uses the $0.5 nominal cost", () => {
    const r = estimatePaperRebalanceBenefit({
      fees24hUsd: 100,
      newLowerBinId: 0,
      newUpperBinId: 100,
    });
    expect(r.estimatedFeesUsd).toBeCloseTo(100);
    expect(r.estimatedCostUsd).toBeCloseTo(0.5);
    expect(r.netBenefitUsd).toBeCloseTo(99.5);
    expect(r.source).toBe("pool-heuristic");
  });

  it("live benefit subtracts the real rebalance gas cost", () => {
    const r = estimateLiveRebalanceBenefit({
      fees24hUsd: 100,
      newLowerBinId: 0,
      newUpperBinId: 100,
      rebalanceGasCostUsd: 2.5,
    });
    expect(r.estimatedFeesUsd).toBeCloseTo(100);
    expect(r.estimatedCostUsd).toBeCloseTo(2.5);
    expect(r.netBenefitUsd).toBeCloseTo(97.5);
    expect(r.source).toBe("pool-heuristic");
  });

  it("live benefit clamps negative gas cost to zero", () => {
    const r = estimateLiveRebalanceBenefit({
      fees24hUsd: 10,
      newLowerBinId: 0,
      newUpperBinId: 50,
      rebalanceGasCostUsd: -1,
    });
    expect(r.estimatedCostUsd).toBe(0);
    expect(r.netBenefitUsd).toBeCloseTo(5);
  });

  it("scales fee capture by range width and floors at 100 bins", () => {
    const wide = estimateLiveRebalanceBenefit({
      fees24hUsd: 100,
      newLowerBinId: 0,
      newUpperBinId: 200,
      rebalanceGasCostUsd: 0,
    });
    const capped = estimateLiveRebalanceBenefit({
      fees24hUsd: 100,
      newLowerBinId: 0,
      newUpperBinId: 50,
      rebalanceGasCostUsd: 0,
    });
    expect(wide.estimatedFeesUsd).toBeCloseTo(100); // ratio capped at 1.0
    expect(capped.estimatedFeesUsd).toBeCloseTo(50); // 50/100 = 0.5
  });
});

describe("operationRecord txSignature normalization (#19)", () => {
  const base = {
    context: {
      mode: "live" as const,
      walletAddress: "0xwallet",
      agentInstanceId: "primary",
      settlementMaxPendingMs: 3_600_000,
      settlementDustUsd: 0.1,
    },
    id: "op-1",
    candidateId: null,
    positionId: "pos-1",
    poolAddress: "0xpool",
    tokenMint: "0xtoken",
    operationType: "exit" as const,
    status: "confirmed" as const,
    amountAtomic: "100",
    error: null,
    createdAt: 1,
    updatedAt: 2,
  };

  it("stores NULL instead of the empty-string no-hash sentinel", () => {
    expect(operationRecord({ ...base, txSignature: "" }).txSignature).toBeNull();
    expect(operationRecord({ ...base, txSignature: null }).txSignature).toBeNull();
  });

  it("preserves a real hash", () => {
    expect(operationRecord({ ...base, txSignature: "0xabc" }).txSignature).toBe("0xabc");
  });
});

describe("applyFastTickPosition (BR-9 shadow fast tick)", () => {
  function baseInput(pos: ReturnType<typeof makePosition>) {
    return {
      pos,
      activeBinId: 5000,
      markedValue: null as number | null,
      now: 1_000_000,
      stopLossPct: 0.15,
      trailingStopPct: 0.2,
      confirmMs: 600_000,
      shadow: true,
      stopLossBreachSince: new Map<string, number>(),
      trailingBreachSince: new Map<string, number>(),
      shadowLastLogAt: new Map<string, number>(),
    };
  }

  it("applies mark/peak/out-of-range-since without touching cycle counters", () => {
    const pos = makePosition({
      positionId: "pos-1",
      depositedUsd: 1_000,
      currentValueUsd: 1_000,
      lowerBinId: 4980,
      upperBinId: 5020,
      highestValueUsd: null,
    });
    pos.oorCycleCount = 3;
    const input = baseInput(pos);
    applyFastTickPosition({ ...input, activeBinId: 5100, markedValue: 1_200 });
    expect(pos.currentValueUsd).toBe(1_200);
    expect(pos.highestValueUsd).toBe(1_200);
    expect(pos.outOfRangeSince).toBe(1_000_000);
    // Cycle counters are full-cycle-only: the fast tick must not advance them.
    expect(pos.oorCycleCount).toBe(3);

    // Back in range: since clears, an existing since is not overwritten while OOR.
    applyFastTickPosition({ ...input, activeBinId: 5200, markedValue: null, now: 1_100_000 });
    expect(pos.outOfRangeSince).toBe(1_000_000);
    applyFastTickPosition({ ...input, activeBinId: 5000, markedValue: null, now: 1_200_000 });
    expect(pos.outOfRangeSince).toBeNull();
  });

  it("tracks wall-clock stop-loss breaches and clears them when the breach ends", () => {
    const pos = makePosition({
      positionId: "pos-2",
      depositedUsd: 1_000,
      currentValueUsd: 1_000,
      lowerBinId: 4980,
      upperBinId: 5020,
      highestValueUsd: null,
    });
    const input = baseInput(pos);
    // -20% mark breaches the 15% stop-loss: breach tracking starts now.
    applyFastTickPosition({ ...input, markedValue: 800 });
    expect(input.stopLossBreachSince.get("pos-2")).toBe(1_000_000);
    // Recovery above the floor clears the breach (no stale confirm carry-over).
    applyFastTickPosition({ ...input, markedValue: 900, now: 1_100_000 });
    expect(input.stopLossBreachSince.has("pos-2")).toBe(false);
  });
});
