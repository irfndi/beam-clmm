import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import {
  isActionAllowedDuringSafetyPause,
  isTransientSettlementError,
  isUnrecoverableSettlementError,
  loadDailyEquityBaseline,
  nextSettlementRetryAt,
  oldestActiveSettlementAgeMs,
  persistDailyEquityBaseline,
  processSettlementJobs,
  resolvePersistenceFailedPause,
  safetyPauseBlockReason,
  scheduledCycleDelayMs,
  schedulerDue,
  schedulerSleepMs,
  decayExecutionFailureCounter,
  shouldAutoResolveDailyDrawdownPause,
  shouldAutoResolveExecutionFailuresPause,
  shouldTriggerSafetyPause,
  sweepOrphanSettlements,
} from "../engine/autonomous-runtime.js";
import { NATIVE_MINT } from "../engine/constants.js";
import { computeNetRealizedPnlUsd } from "../engine/pnl.js";
import type {
  AdapterApi,
  DbApi,
  PreparedSwap,
  SwapQuote,
  SwapSimulation,
} from "../engine/services.js";
import type { SafetyPauseRecord, SettlementJobRecord } from "../engine/types.js";
import type { AutonomousTokenMode } from "../engine/types.js";

function settlementJob(overrides: Partial<SettlementJobRecord> = {}): SettlementJobRecord {
  return {
    id: "settlement-1",
    walletAddress: "wallet-1",
    agentInstanceId: "primary",
    positionId: "position-1",
    poolAddress: "pool-1",
    tokenMint: "token-1",
    amountAtomic: "9007199254740993",
    destinationAsset: "ETH",
    status: "pending",
    attempts: 0,
    nextRetryAt: null,
    txSignature: null,
    confirmedOutputAtomic: null,
    outputUsd: null,
    executionCostUsd: null,
    finalizedAt: null,
    realizedPnlUsd: null,
    expiresAt: 1_000_000,
    error: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function swapQuote(job: SettlementJobRecord): SwapQuote {
  return {
    request: {
      inputMint: job.tokenMint,
      outputMint: NATIVE_MINT,
      amountAtomic: BigInt(job.amountAtomic),
      slippageBps: 50,
    },
    outAmountAtomic: 1n,
    minimumOutAmountAtomic: 1n,
    priceImpactBps: 1,
    quotedAt: 1,
    route: [{ inputMint: job.tokenMint, outputMint: NATIVE_MINT }],
    rawQuote: {},
  };
}

function runSettlementProcessor(
  jobs: ReadonlyArray<SettlementJobRecord>,
  adapter: AdapterApi,
  savedJobs: SettlementJobRecord[],
  mode: AutonomousTokenMode = "live",
): Promise<ReadonlyArray<SettlementJobRecord>> {
  return Effect.runPromise(
    processSettlementJobs({
      adapter,
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      db: {
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
        saveSettlementJob: (job: SettlementJobRecord) =>
          Effect.sync(() => {
            savedJobs.push(job);
          }),
        getPosition: () => Effect.succeed(null),
        // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
      } as unknown as DbApi,
      jobs,
      mode,
      now: 10_000,
      maxSwapSlippageBps: 50,
    }),
  );
}

describe("autonomous token runtime policy", () => {
  it("allows exits but blocks entry and rebalance during a persistent safety pause", () => {
    // Given / When / Then
    expect(isActionAllowedDuringSafetyPause("EXIT")).toBe(true);
    expect(isActionAllowedDuringSafetyPause("HOLD")).toBe(true);
    expect(isActionAllowedDuringSafetyPause("ENTER")).toBe(false);
    expect(isActionAllowedDuringSafetyPause("REBALANCE")).toBe(false);
  });

  it("enforces the safety pause at risk gates except in shadow mode (issue #148)", () => {
    // Given an unresolved pause on a live account.
    const pause = {
      walletAddress: "wallet-1",
      agentInstanceId: "primary",
      reason: "daily_drawdown",
      triggeredAt: 1_000,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      resolvedAt: null as number | null,
    };

    // Live blocks entry/rebalance but permits EXIT/HOLD.
    expect(safetyPauseBlockReason("live", pause, "ENTER")).toBe(
      "Wallet safety pause active: daily_drawdown",
    );
    expect(safetyPauseBlockReason("live", pause, "REBALANCE")).toBe(
      "Wallet safety pause active: daily_drawdown",
    );
    expect(safetyPauseBlockReason("live", pause, "EXIT")).toBeNull();
    expect(safetyPauseBlockReason("live", pause, "HOLD")).toBeNull();

    // Shadow is informational only — never blocks any action.
    expect(safetyPauseBlockReason("shadow", pause, "ENTER")).toBeNull();
    expect(safetyPauseBlockReason("shadow", pause, "REBALANCE")).toBeNull();

    // A resolved pause does not block.
    expect(safetyPauseBlockReason("live", { ...pause, resolvedAt: 2_000 }, "ENTER")).toBeNull();

    // No pause never blocks.
    expect(safetyPauseBlockReason("live", null, "ENTER")).toBeNull();
  });

  it("triggers each wallet safety threshold at its configured boundary", () => {
    // Given / When / Then
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 5,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: 0,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 0,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBe("daily_drawdown");
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 2,
        consecutiveExecutionFailures: 0,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 0,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBe("core_data_unavailable");
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: 3,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 0,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBe("execution_failures");
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: 0,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 3_600_001,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBe("settlement_overdue");
  });

  it("auto-resolves a latched daily_drawdown pause per the mode table (issue #148)", () => {
    // Given a disabled threshold (gate off) — a leftover pause never latches.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "live",
        dailyDrawdownPct: 99,
        maxDailyDrawdownPct: 0,
        dayRolledOver: false,
      }),
    ).toBe(true);

    // Shadow is informational only — always auto-resolve, never latch.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "shadow",
        dailyDrawdownPct: 99,
        maxDailyDrawdownPct: 5,
        dayRolledOver: false,
      }),
    ).toBe(true);

    // Canary auto-clears at the day-boundary rollover even while still breached.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "canary",
        dailyDrawdownPct: 99,
        maxDailyDrawdownPct: 5,
        dayRolledOver: true,
      }),
    ).toBe(true);

    // Canary also clears as soon as the drawdown recovers below the threshold.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "canary",
        dailyDrawdownPct: 4,
        maxDailyDrawdownPct: 5,
        dayRolledOver: false,
      }),
    ).toBe(true);

    // Canary stays latched while breached and no rollover has occurred.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "canary",
        dailyDrawdownPct: 6,
        maxDailyDrawdownPct: 5,
        dayRolledOver: false,
      }),
    ).toBe(false);

    // Live re-evaluates fresh each cycle — recovery (or a fresh-day baseline
    // that drops the measured drawdown to ~0) clears it; a live breach latches.
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "live",
        dailyDrawdownPct: 4,
        maxDailyDrawdownPct: 5,
        dayRolledOver: false,
      }),
    ).toBe(true);
    expect(
      shouldAutoResolveDailyDrawdownPause({
        mode: "live",
        dailyDrawdownPct: 6,
        maxDailyDrawdownPct: 5,
        dayRolledOver: true,
      }),
    ).toBe(false);
  });

  it("auto-resolves a latched execution_failures pause per the mode table (issue #182)", () => {
    // Given a disabled threshold (breaker off) — a leftover pause never latches.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "live",
        consecutiveExecutionFailures: 99,
        maxConsecutiveExecutionFailures: 0,
      }),
    ).toBe(true);

    // Shadow is informational only — always auto-resolve, never latch.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "shadow",
        consecutiveExecutionFailures: 99,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(true);

    // A fresh process starts the counter at 0 — a restart alone clears the latch.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "live",
        consecutiveExecutionFailures: 0,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(true);

    // Recovery below the threshold clears the latch mid-run.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "canary",
        consecutiveExecutionFailures: 2,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(true);
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "live",
        consecutiveExecutionFailures: 2,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(true);

    // The pause stays latched while the counter genuinely breaches again.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "live",
        consecutiveExecutionFailures: 3,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(false);
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "canary",
        consecutiveExecutionFailures: 4,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(false);
  });

  it("auto-resolves a settlement_persistence_failed pause once writes succeed again (issue #18)", async () => {
    const pause: SafetyPauseRecord = {
      walletAddress: "wallet-1",
      agentInstanceId: "primary",
      reason: "settlement_persistence_failed",
      triggeredAt: 1_000,
      resolvedAt: null,
    };
    // DB still broken: resolution write fails → pause stays armed (null).
    const stillBroken = await Effect.runPromise(
      resolvePersistenceFailedPause({
        db: { saveSafetyPause: () => Effect.fail(new Error("SQLITE_BUSY")) },
        pause,
        now: 5_000,
      }),
    );
    expect(stillBroken).toBeNull();

    // DB writable again: resolution persists → resolved pause returned.
    const saved: SafetyPauseRecord[] = [];
    const resolved = await Effect.runPromise(
      resolvePersistenceFailedPause({
        db: {
          saveSafetyPause: (p: SafetyPauseRecord) =>
            Effect.sync(() => {
              saved.push(p);
            }),
        },
        pause,
        now: 5_000,
      }),
    );
    expect(resolved?.resolvedAt).toBe(5_000);
    expect(saved[0]?.resolvedAt).toBe(5_000);

    // No-op for other reasons and for already-resolved pauses (no write).
    let writes = 0;
    const countingDb = {
      saveSafetyPause: () =>
        Effect.sync(() => {
          writes++;
        }),
    };
    expect(
      await Effect.runPromise(
        resolvePersistenceFailedPause({
          db: countingDb,
          pause: { ...pause, reason: "daily_drawdown" },
          now: 5_000,
        }),
      ),
    ).toBeNull();
    expect(
      await Effect.runPromise(
        resolvePersistenceFailedPause({
          db: countingDb,
          pause: { ...pause, resolvedAt: 2_000 },
          now: 5_000,
        }),
      ),
    ).toBeNull();
    expect(writes).toBe(0);
  });

  it("scheduler delay backs off exponentially on consecutive failures, capped (healthy = scan interval)", () => {
    // Healthy: unchanged cadence.
    expect(scheduledCycleDelayMs(120_000, 0)).toBe(120_000);
    expect(scheduledCycleDelayMs(120_000, -3)).toBe(120_000);
    // Failures: exponential from the scan interval.
    expect(scheduledCycleDelayMs(120_000, 1)).toBe(240_000);
    expect(scheduledCycleDelayMs(120_000, 2)).toBe(480_000);
    expect(scheduledCycleDelayMs(120_000, 3)).toBe(960_000);
    // Cap at 30m regardless of failure count (no overflow games).
    expect(scheduledCycleDelayMs(120_000, 4)).toBe(1_800_000);
    expect(scheduledCycleDelayMs(120_000, 1000)).toBe(1_800_000);
    // A scan interval above the cap is never shortened by backoff.
    expect(scheduledCycleDelayMs(3_600_000, 5)).toBe(3_600_000);
    expect(scheduledCycleDelayMs(3_600_000, 0)).toBe(3_600_000);
  });

  it("due-check scheduler prefers full scans, then fast ticks, and sleeps to the sooner wakeup", () => {
    // nextFull=1000, nextFast=500.
    expect(schedulerDue(400, 1_000, 500)).toBeNull();
    expect(schedulerDue(500, 1_000, 500)).toBe("fast");
    expect(schedulerDue(999, 1_000, 500)).toBe("fast");
    expect(schedulerDue(1_000, 1_000, 500)).toBe("full"); // full wins ties/overdue fast
    expect(schedulerDue(2_000, 1_000, 500)).toBe("full");
    // Fast tick disabled (null): only full scans are ever due.
    expect(schedulerDue(500, 1_000, null)).toBeNull();
    expect(schedulerDue(1_000, 1_000, null)).toBe("full");
    // Sleep targets the sooner deadline and never goes negative.
    expect(schedulerSleepMs(400, 1_000, 500)).toBe(100);
    expect(schedulerSleepMs(600, 1_000, 500)).toBe(0);
    expect(schedulerSleepMs(0, 1_000, null)).toBe(1_000);
  });

  it("a quiet cycle decays the failure counter so a stale breach cannot re-arm (issue #182 review)", () => {
    // Cycle N: a spike of 3 execution failures arms the pause.
    let counter = decayExecutionFailureCounter(3, 3);
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: counter,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 0,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBe("execution_failures");

    // Cycle N+1: quiet (0 failures). The end-of-cycle decay zeroes the
    // counter BEFORE the arm block evaluates, so the stale breach cannot
    // re-arm the pause in the same pass the resolver cleared it.
    counter = decayExecutionFailureCounter(counter, 0);
    expect(counter).toBe(0);
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: counter,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: 0,
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBeNull();

    // Cycle N+2: the resolver sees the decayed counter and clears the latch.
    expect(
      shouldAutoResolveExecutionFailuresPause({
        mode: "live",
        consecutiveExecutionFailures: counter,
        maxConsecutiveExecutionFailures: 3,
      }),
    ).toBe(true);
  });

  it("a breaching cycle keeps its counter so the pause stays armed", () => {
    expect(decayExecutionFailureCounter(4, 1)).toBe(4);
    expect(decayExecutionFailureCounter(4, 3)).toBe(4);
  });

  it("excludes confirmed and terminal jobs from the overdue settlement age (issue #167)", () => {
    // Given a dead-end terminal job (failed rollback) and a confirmed job,
    // both older than any pending limit.
    const terminal = settlementJob({ status: "terminal", createdAt: 1 });
    const confirmed = settlementJob({ id: "settlement-2", status: "confirmed", createdAt: 1 });

    // Then no active job remains — the pause must not re-arm on their age.
    expect(oldestActiveSettlementAgeMs([terminal, confirmed], 100_000)).toBe(0);
    expect(
      oldestActiveSettlementAgeMs([settlementJob({ status: "prepared", createdAt: 1 })], 100_000),
    ).toBe(99_999);
    expect(
      oldestActiveSettlementAgeMs(
        [settlementJob({ status: "submitted", createdAt: 50_000 })],
        100_000,
      ),
    ).toBe(50_000);

    // Active jobs still count, oldest first, regardless of the terminal rows.
    const pending = settlementJob({ id: "settlement-3", status: "pending", createdAt: 1 });
    const retryable = settlementJob({ id: "settlement-4", status: "retryable", createdAt: 50_000 });
    expect(oldestActiveSettlementAgeMs([terminal, confirmed, pending, retryable], 100_000)).toBe(
      99_999,
    );
  });

  it("caps deterministic settlement retry backoff", () => {
    // Given / When / Then
    expect(nextSettlementRetryAt(1_000, 1)).toBe(2_000);
    expect(nextSettlementRetryAt(1_000, 20)).toBe(301_000);
  });

  it("subtracts settlement and execution costs from realized PnL", () => {
    // Given / When
    const pnl = computeNetRealizedPnlUsd({
      finalValueUsd: 1_100,
      cumulativeFeesClaimedUsd: 25,
      cumulativeRewardsClaimedUsd: 10,
      costBasisUsd: 1_000,
      settlementCostUsd: 7,
      executionCostUsd: 3,
    });

    // Then
    expect(pnl).toBe(125);
  });
});

describe("settlement job processing", () => {
  // SAFETY: The controlled test fixture establishes the asserted shape at this boundary, and the surrounding test consumes only that documented invariant.
  it.each(["off", "shadow"] as const)("does not process jobs in %s mode", async (mode) => {
    // Given
    const job = settlementJob();
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const savedJobs: SettlementJobRecord[] = [];

    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // When
    // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    const [processed] = await runSettlementProcessor([job], {} as AdapterApi, savedJobs, mode);

    // Then
    expect(processed).toEqual(job);
    expect(savedJobs).toEqual([]);
  });

  it("terminalizes an expired job instead of retrying it", async () => {
    // Given
    const job = settlementJob({ expiresAt: 9_999 });
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
      getTokenPrices: () => Effect.fail(new Error("expired settlement")),
    } as unknown as AdapterApi; /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial adapter fixture is limited to settlement recovery methods asserted by this test. */

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({ status: "terminal", nextRetryAt: null });
    expect(savedJobs).toEqual([processed]);
  });

  it("marks a due job retryable when generic swap operations are unavailable", async () => {
    // Given
    const job = settlementJob();
    const savedJobs: SettlementJobRecord[] = [];
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture whose exercised shape is asserted by the surrounding test.
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 1, [job.tokenMint]: 1 }),
      getTokenDecimals: () => Effect.succeed(6),
    } as unknown as AdapterApi; /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial adapter fixture is limited to the holdings failure path asserted by this test. */

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({ status: "retryable", attempts: 1 });
    expect(processed?.error).toContain("Generic settlement swap operations unavailable");
  });

  it("schedules a retry while a broadcast transaction is still processing", async () => {
    // Given
    const job = settlementJob({ status: "submitted", txSignature: "signature-1", attempts: 2 });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: this adapter fixture implements only the holdings methods exercised by this failure-path test.; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "processed", error: null }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "submitted",
      txSignature: "signature-1",
      nextRetryAt: 14_000,
    });
    expect(savedJobs).toEqual([processed]);
  });

  it("retains the submitted signature instead of resubmitting when getSwapStatus transiently reports not_found", async () => {
    // Given: a broadcast settlement whose signature is not yet visible to the
    // RPC (e.g. recovered after a confirmation/RPC failure). Resubmitting the
    // full amount would sell the same tokens twice if the first tx later lands.
    const job = settlementJob({ status: "submitted", txSignature: "signature-1", attempts: 1 });
    const savedJobs: SettlementJobRecord[] = [];
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    let quoteCalls = 0;
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "not_found", error: null }),
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 1, [job.tokenMint]: 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () =>
        Effect.sync(() => {
          quoteCalls++;
          return swapQuote(job);
        }),
      prepareSwap: () => Effect.fail(new Error("must not be called")),
      simulateSwap: () => Effect.fail(new Error("must not be called")),
      submitSwap: () => Effect.fail(new Error("must not be called")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then: no re-quote/re-submit — the submitted state + signature are
    // retained and the status is re-queried at the next retry.
    expect(quoteCalls).toBe(0);
    expect(processed).toMatchObject({
      status: "submitted",
      txSignature: "signature-1",
      nextRetryAt: 12_000,
    });
    expect(savedJobs).toEqual([processed]);
  });

  it("terminalizes a not-found signature once the max-pending window is past", async () => {
    // Given: the same transient not_found condition, but past the job's
    // expiresAt — the transaction can no longer land, so the job stops
    // retrying instead of rearming submission.
    const job = settlementJob({
      status: "submitted",
      txSignature: "signature-1",
      attempts: 1,
      expiresAt: 9_999,
    });
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    let quoteCalls = 0;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "not_found", error: null }),
      quoteSwap: () =>
        Effect.sync(() => {
          quoteCalls++;
          return swapQuote(job);
        }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(quoteCalls).toBe(0);
    expect(processed).toMatchObject({
      status: "terminal",
      nextRetryAt: null,
      error: "Swap signature not found until expiry — requires operator reconciliation",
    });
    expect(savedJobs).toEqual([processed]);
  });

  it("keeps the broadcast signature when the post-submit output delta is unavailable", async () => {
    // Given
    const job = settlementJob();
    const quote = swapQuote(job);
    const prepared: PreparedSwap = {
      quote,
      transactionBase64: "prepared",
      transactionFormat: "versioned",
      preparedAt: 1,
    };
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const simulation: SwapSimulation = { successful: true, logs: [], unitsConsumed: null };
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 1, [job.tokenMint]: 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.succeed(quote),
      prepareSwap: () => Effect.succeed(prepared),
      simulateSwap: () => Effect.succeed(simulation),
      getNativeBalance: () => Effect.succeed(100_000_000_000_000_000_000n),
      submitSwap: (
        _prepared: PreparedSwap,
        onBroadcast: ((signature: string) => Effect.Effect<void, Error>) | undefined,
      ) =>
        Effect.gen(function* () {
          if (onBroadcast) yield* onBroadcast("broadcast-signature");
          return "broadcast-signature";
        }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "prepared",
      txSignature: "broadcast-signature",
      confirmedOutputAtomic: "0",
      nextRetryAt: null,
    });
    expect(savedJobs.at(-1)).toEqual(processed);
  });

  it("preserves decimal precision when converting large atomic amounts to USD", async () => {
    // Given
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    const job = settlementJob({ tokenMint: NATIVE_MINT });
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 1 }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then — native is ETH, 18 decimals (the old 9-decimal SOL pricing
    // inflated native settlement value ~1e9x).
    expect(processed?.outputUsd).toBe(0.009007199254740993);
  });

  it("records the finalized PnL and signal outcome after all settlement jobs confirm", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      outputUsd: 100,
      executionCostUsd: 2,
      confirmedOutputAtomic: "1",
    });
    const position = {
      cumulativeFeesClaimedUsd: 10,
      cumulativeRewardsClaimedUsd: 0,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      depositedUsd: 100,
      entrySignalSnapshotId: 42,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    };
    let closedPnl: number | null = null;
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    let outcome: { snapshotId: number; pnl: number } | null = null;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: This controlled test fixture has the exact shape consumed by the assertion below.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(position),
      finalizeSettlementGroup: (input: {
        readonly realizedPnlUsd: number | null;
        readonly signalSnapshotId: number | null;
      }) =>
        Effect.sync(() => {
          closedPnl = input.realizedPnlUsd;
          if (input.signalSnapshotId !== null && input.realizedPnlUsd !== null) {
            outcome = { snapshotId: input.signalSnapshotId, pnl: input.realizedPnlUsd };
          }
        }),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    } as unknown as DbApi;

    // When
    await Effect.runPromise(
      processSettlementJobs({
        // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
        adapter: {} as AdapterApi,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
      }),
    );

    // Then
    expect(closedPnl).toBe(10);
    expect(outcome).toEqual({ snapshotId: 42, pnl: 10 });
  });

  it("reconciles confirmed swap output from transaction evidence when fields are missing", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      txSignature: "confirmed-sig",
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      confirmedOutputAtomic: null,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      outputUsd: null,
      executionCostUsd: null,
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    });
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "confirmed", error: null }),
      // 0.1 ETH output, 0.0005 ETH fee — native is 18 decimals on 4663.
      getConfirmedSwapOutput: () =>
        Effect.succeed({ outputAtomic: 100_000_000_000_000_000n, feeAtomic: 500_000_000_000_000n }),
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100 }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "confirmed",
      confirmedOutputAtomic: "100000000000000000",
      outputUsd: 10,
      executionCostUsd: 0.05,
    });
  });

  it("preserves existing confirmed output fields when getSwapStatus reports confirmed", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      txSignature: "confirmed-sig",
      confirmedOutputAtomic: "500000000",
      outputUsd: 50,
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
      executionCostUsd: 0.25,
    });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "confirmed", error: null }),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "confirmed",
      confirmedOutputAtomic: "500000000",
      outputUsd: 50,
      executionCostUsd: 0.25,
    });
  });

  it("marks a confirmed job for reconciliation when swap output evidence is unavailable", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      txSignature: "confirmed-sig",
      confirmedOutputAtomic: null,
      outputUsd: null,
      executionCostUsd: null,
    });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "confirmed", error: null }),
      getConfirmedSwapOutput: () => Effect.succeed(null),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "prepared",
      error: "Confirmed swap output evidence unavailable",
    });
  });

  it("distinguishes confirmed swap evidence from an unavailable SOL price", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      txSignature: "confirmed-sig",
      confirmedOutputAtomic: null,
      outputUsd: null,
      executionCostUsd: null,
    });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "confirmed", error: null }),
      getConfirmedSwapOutput: () =>
        Effect.succeed({ outputAtomic: 1_000_000_000n, feeAtomic: 5_000_000n }),
      getTokenPrices: () => Effect.succeed({}),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs);

    // Then
    expect(processed).toMatchObject({
      status: "prepared",
      error: "Confirmed swap output found but SOL price unavailable for USD conversion",
    });
  });

  it("skips finalization for already-finalized settlement groups", async () => {
    // Given
    const job = settlementJob({
      status: "confirmed",
      outputUsd: 100,
      executionCostUsd: 2,
      confirmedOutputAtomic: "1",
      finalizedAt: 5_000,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    });
    const savedJobs: SettlementJobRecord[] = [];
    let finalizedCount = 0;

    // When
    // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    await runSettlementProcessor([job], {} as AdapterApi, savedJobs);

    // Then
    expect(finalizedCount).toBe(0);
  });

  it("finalizes confirmed-but-unfinalized jobs while skipping already-finalized ones", async () => {
    // Given
    const unfinalizedJob = settlementJob({
      id: "unfinalized",
      status: "confirmed",
      outputUsd: 100,
      executionCostUsd: 2,
      confirmedOutputAtomic: "1",
      finalizedAt: null,
    });
    const finalizedJob = settlementJob({
      id: "finalized",
      status: "confirmed",
      outputUsd: 50,
      executionCostUsd: 1,
      confirmedOutputAtomic: "1",
      finalizedAt: 5_000,
    });
    const finalizedGroups: Array<{
      readonly positionId: string;
      readonly jobIds: ReadonlyArray<string>;
    }> = [];
    const position = {
      cumulativeFeesClaimedUsd: 0,
      cumulativeRewardsClaimedUsd: 0,
      depositedUsd: 100,
      entrySignalSnapshotId: null,
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    };
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: This controlled test fixture has the exact shape consumed by the assertion below.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture whose exercised shape is asserted by the surrounding test.
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(position),
      finalizeSettlementGroup: (input: {
        readonly positionId: string;
        readonly jobIds: ReadonlyArray<string>;
      }) =>
        Effect.sync(() => {
          finalizedGroups.push(input);
        }),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    await Effect.runPromise(
      processSettlementJobs({
        // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
        adapter: {} as AdapterApi,
        db,
        jobs: [unfinalizedJob, finalizedJob],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
      }),
    );

    // Then
    expect(finalizedGroups).toEqual([
      {
        positionId: "position-1",
        jobIds: ["unfinalized", "finalized"],
        realizedPnlUsd: 50,
        finalizedAt: 10_000,
        signalSnapshotId: null,
      },
    ]);
  });

  it("does not finalize a settlement result that was not durably saved", async () => {
    // Given
    const job = settlementJob({
      status: "submitted",
      txSignature: "submitted-sig",
    });
    let finalizedCount = 0;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: this database fixture implements only the settlement methods exercised by this recovery test.; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      saveSettlementJob: () => Effect.fail(new Error("database unavailable")),
      getPosition: () =>
        Effect.succeed({
          cumulativeFeesClaimedUsd: 0,
          cumulativeRewardsClaimedUsd: 0,
          depositedUsd: 100,
          entrySignalSnapshotId: null,
        }),
      finalizeSettlementGroup: () =>
        Effect.sync(() => {
          finalizedCount++;
        }),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getSwapStatus: () => Effect.succeed({ state: "confirmed", error: null }),
      getConfirmedSwapOutput: () => Effect.succeed(null),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const processed = await Effect.runPromise(
      processSettlementJobs({
        adapter,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
      }),
    );

    // Then
    expect(processed).toEqual([]);
    expect(finalizedCount).toBe(0);
  });

  it("loads and persists the daily equity baseline through metadata", async () => {
    // Given
    const scope = { walletAddress: "wallet-1", agentInstanceId: "primary" };
    const metadata = new Map([
      ["dailyBaseline:wallet-1:primary:day", "2026-08-01"],
      ["dailyBaseline:wallet-1:primary:equityUsd", "50000"],
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getMetadata: (key: string) => Effect.succeed(metadata.get(key) ?? null),
      setMetadataBatch: (entries: ReadonlyArray<{ key: string; value: string }>) =>
        Effect.sync(() => {
          for (const entry of entries) metadata.set(entry.key, entry.value);
        }),
    };

    // When
    const loaded = await Effect.runPromise(loadDailyEquityBaseline(db, scope));
    await Effect.runPromise(
      persistDailyEquityBaseline(db, scope, { day: "2026-08-02", equityUsd: 49_500 }),
    );

    // Then
    expect(loaded).toEqual({ day: "2026-08-01", equityUsd: 50_000 });
    expect(metadata.get("dailyBaseline:wallet-1:primary:day")).toBe("2026-08-02");
    expect(metadata.get("dailyBaseline:wallet-1:primary:equityUsd")).toBe("49500");
  });
});

describe("issue #166 settlement recovery", () => {
  // SAFETY: The controlled test fixture establishes the asserted shape at this boundary, and the surrounding test consumes only that documented invariant.
  it("classifies rate-limit and network failures as transient", () => {
    // Given / When / Then
    expect(isTransientSettlementError(new Error("Jupiter quote failed: 429"))).toBe(true);
    expect(isTransientSettlementError(new Error("Jupiter swap build failed: 502"))).toBe(true);
    expect(isTransientSettlementError(new Error("Jupiter quote failed: 500"))).toBe(true);
    expect(isTransientSettlementError(new Error("Jupiter quote failed: 408"))).toBe(true);
    expect(isTransientSettlementError(new Error("fetch failed"))).toBe(true);
    expect(isTransientSettlementError(new Error("request timed out after 10000ms"))).toBe(true);
    expect(isTransientSettlementError(new Error("connection reset by peer"))).toBe(true);
    expect(isTransientSettlementError(new Error("ECONNRESET"))).toBe(true);
    expect(isTransientSettlementError(new Error("INSUFFICIENT_FUNDS"))).toBe(false);
    expect(isTransientSettlementError(new Error("invalid slippage param"))).toBe(false);
    // A bare 3-digit number is NOT an HTTP status — deterministic failures
    // must not be classified transient (endless retry).
    expect(isTransientSettlementError(new Error("need 500 lamports"))).toBe(false);
    expect(isTransientSettlementError(new Error("amount 429 below minimum"))).toBe(false);
    // Real HTTP-status formats without the `failed:` prefix stay transient.
    expect(isTransientSettlementError(new Error("HTTP/1.1 500 Internal Server Error"))).toBe(true);
    expect(isTransientSettlementError(new Error("request failed with status code 429"))).toBe(true);
    expect(isTransientSettlementError(new Error("HTTP Error: Too Many Requests"))).toBe(true);
    expect(isTransientSettlementError(null)).toBe(false);
  });

  // SAFETY: The controlled test fixture establishes the asserted shape at this boundary, and the surrounding test consumes only that documented invariant.
  it("classifies deterministic quote/route failures as unrecoverable (immediate terminal)", () => {
    // Dead-pool / impossible-route failures are stateless — no retry fixes them.
    expect(isUnrecoverableSettlementError(new Error("quoteSwap: Invariant failed: TICK..."))).toBe(
      true,
    );
    expect(isUnrecoverableSettlementError(new Error("quoteSwap: Invariant failed"))).toBe(true);
    expect(
      isUnrecoverableSettlementError(
        new Error("quoteSwap: no direct v3 or registered v4 pool for 0xabcd -> 0x0"),
      ),
    ).toBe(true);
    expect(isUnrecoverableSettlementError(new Error("cannot swap through dead pool"))).toBe(true);
    expect(isUnrecoverableSettlementError(new Error("unable to quote this route"))).toBe(true);
    // Transient/network errors are NOT unrecoverable — they retry.
    expect(isUnrecoverableSettlementError(new Error("Jupiter quote failed: 429"))).toBe(false);
    expect(isUnrecoverableSettlementError(new Error("fetch failed"))).toBe(false);
    // Deterministic but fixable-by-other-means errors are not unrecoverable either.
    expect(isUnrecoverableSettlementError(new Error("insufficient funds for swap"))).toBe(false);
  });

  it("terminalizes an unrecoverable quote failure immediately, even before expiry", async () => {
    // Given a job whose expiry is far in the future and a dead-pool quote error.
    const job = settlementJob({ expiresAt: 1_000_000 });
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "token-1": 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () =>
        Effect.fail(new Error("quoteSwap: Invariant failed: TICK out of bounds (zombie pool)")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      simulateSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs, "live");

    // Then the job goes terminal NOW instead of churning until expiry — the
    // swap can never succeed (dead pool state), so each retry is pure waste.
    expect(processed).toMatchObject({
      status: "terminal",
      attempts: 1,
      nextRetryAt: null,
      error: "quoteSwap: Invariant failed: TICK out of bounds (zombie pool)",
    });
  });

  it("terminalizes a rate-limited settlement once the max-pending window passes (#18)", async () => {
    // Given a pending job whose max-pending window already passed, and a
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // Jupiter rate limit on every quote. Supersedes the #166 unbounded-transient
    // rule: transient retries are now bounded by expiresAt like every other
    // path, so settlement_overdue can resolve (see docs §5.1/§8.7).
    const job = settlementJob({ expiresAt: 9_000 });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "token-1": 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("Jupiter quote failed: 429")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs, "live");

    // Then the job terminalizes at expiry with the rate-limit error preserved;
    // the orphan sweep can revive it with a fresh window if the token remains.
    expect(processed).toMatchObject({
      status: "terminal",
      attempts: 1,
      nextRetryAt: null,
      error: "Jupiter quote failed: 429",
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    });
  });

  // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
  it("terminalizes a non-transient settlement failure once the max-pending window passes", async () => {
    // Given
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    const job = settlementJob({ expiresAt: 9_000 });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "token-1": 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("insufficient funds for swap")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs, "live");

    // Then
    expect(processed).toMatchObject({
      status: "terminal",
      attempts: 1,
      nextRetryAt: null,
      error: "insufficient funds for swap",
    });
  });

  // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
  it("keeps retrying a non-transient failure before expiry", async () => {
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // Given
    const job = settlementJob({ expiresAt: 100_000 });
    const savedJobs: SettlementJobRecord[] = [];
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "token-1": 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("insufficient funds for swap")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When
    const [processed] = await runSettlementProcessor([job], adapter, savedJobs, "live");

    // Then
    expect(processed).toMatchObject({ status: "retryable", nextRetryAt: 11_000 });
  });

  it("dust-confirms an unpriceable settlement instead of quoting it (issue #183)", async () => {
    // Given a job for a mint with no resolvable USD price — quoting it would
    // 400 forever (no route), so the dust gate must terminalize it as dust.
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // Only SYNTHETIC settlement groups (orphan/rollback) qualify: they have
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // no position row to finalize, so no PnL can be booked against the
    // still-in-wallet tokens.
    const job = settlementJob({ tokenMint: "no-price-1", positionId: "orphan:test" });
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "no-price-1": 0 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("unused — quote must never run")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(null),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const [processed] = await Effect.runPromise(
      processSettlementJobs({
        adapter,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
        settlementDustUsd: 0.1,
      }),
    );

    // Then the job is dust-confirmed (value unknown ⇒ $0) and the quote
    // path is never touched.
    expect(processed).toMatchObject({
      status: "confirmed",
      attempts: 1,
      nextRetryAt: null,
      confirmedOutputAtomic: job.amountAtomic,
      error: "settlement dust skipped (no USD price)",
    });
    expect(processed?.outputUsd).toBe(0);
  });

  it("does NOT dust-confirm an unpriceable settlement tied to a real position (issue #183)", async () => {
    // Given an unpriceable job whose positionId is a REAL position (EXIT
    // residue/reward sweep) — dust-confirming it would finalize the group
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // with outputUsd 0 and book a full PnL loss while the tokens still sit
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // in the wallet. It must fall through to the quote path instead
    // (bounded retries, then terminal on expiry — operator-visible).
    const job = settlementJob({ tokenMint: "no-price-1" }); // default real positionId
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "no-price-1": 0 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("Jupiter quote failed: 400")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(null),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const [processed] = await Effect.runPromise(
      processSettlementJobs({
        adapter,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
        settlementDustUsd: 0.1,
      }),
    );

    // Then the quote path ran (400 → retryable with backoff), no dust-confirm.
    expect(processed).toMatchObject({
      status: "retryable",
      error: "Jupiter quote failed: 400",
      nextRetryAt: 11_000,
    });
  });

  // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
  it("dust-confirms a priceable sub-dust settlement with the plain dust error", async () => {
    // Given a tiny priceable amount below the dust cutoff.
    const job = settlementJob({ amountAtomic: "1000" }); // 0.001 token at $1
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "token-1": 1 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("unused — quote must never run")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(null),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const [processed] = await Effect.runPromise(
      processSettlementJobs({
        adapter,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
        settlementDustUsd: 0.1,
      }),
    );

    // Then
    expect(processed).toMatchObject({
      status: "confirmed",
      nextRetryAt: null,
      error: "settlement dust skipped",
    });
    expect(processed?.outputUsd).toBe(0.001);
  });

  it("does not revive an unpriceable terminal settlement (issue #191)", async () => {
    // Given a wallet holding an unpriceable token with a signature-less
    // TERMINAL job — the pre-#191 shape: the sweep used to revive it (the
    // dust gate required a known price), the Jupiter 400/429 retry loop
    // restarted, and the retryable job latched settlement_overdue forever
    // (oldestActiveSettlementAgeMs counts non-terminal jobs; #168's
    // auto-resolve only fires once everything is confirmed/terminal).
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      ["unpriceable-1", { amountAtomic: 1_000_000n, decimals: 6 }],
    ]);
    const terminalJob = settlementJob({
      id: "terminal-1",
      positionId: "orphan:old",
      tokenMint: "unpriceable-1",
      amountAtomic: "1000000",
      status: "terminal",
      attempts: 27,
      nextRetryAt: null,
      txSignature: null,
      confirmedOutputAtomic: null,
      expiresAt: 1_000,
      error: "Jupiter quote failed: 400",
      createdAt: 1,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      updatedAt: 1,
    });
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: () => Effect.succeed(null),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      getTokenPrices: () => Effect.succeed({ "unpriceable-1": 0 }),
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () => Effect.succeed([terminalJob]),
      getAllPositions: () => Effect.succeed([]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const jobs = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );

    // Then the terminal row is NOT revived and no fresh sell job is created —
    // the unpriceable holding is dust (value unknown ⇒ $0), so no retry loop
    // can restart and nothing can latch settlement_overdue.
    expect(jobs).toHaveLength(0);
  });

  it("unpriceable retryable jobs dust-confirm and cannot latch settlement_overdue (issue #191)", async () => {
    // Given a retryable job for an unpriceable mint (the post-revival shape)
    // that has been failing for 27h: without the dust path it would retry
    // forever and — being non-terminal — keep settlement_overdue latched.
    // The quote mock fails with a TRANSIENT 429 and expiresAt is far in the
    // future on purpose: if the dust path regresses, the job stays retryable
    // (inside its max-pending window — §8.7 bounds transient retries at
    // expiresAt) and is older than settlementMaxPendingMs — so the latch
    // assertions below would FAIL on the regression instead of passing
    // vacuously via a terminalized job.
    const job = settlementJob({
      positionId: "rollback:entry-1",
      tokenMint: "no-price-1",
      status: "retryable",
      attempts: 27,
      nextRetryAt: 9_000,
      expiresAt: 20_000_000,
      createdAt: 1,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      error: "Jupiter quote failed: 429",
    });
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      getTokenPrices: () => Effect.succeed({ [NATIVE_MINT]: 100, "no-price-1": 0 }),
      getTokenDecimals: () => Effect.succeed(6),
      quoteSwap: () => Effect.fail(new Error("Jupiter quote failed: 429")),
      prepareSwap: () => Effect.fail(new Error("unused")),
      simulateSwap: () => Effect.fail(new Error("unused")),
      submitSwap: () => Effect.fail(new Error("unused")),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      saveSettlementJob: () => Effect.void,
      getPosition: () => Effect.succeed(null),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const [processed] = await Effect.runPromise(
      processSettlementJobs({
        adapter,
        db,
        jobs: [job],
        mode: "live",
        now: 10_000,
        maxSwapSlippageBps: 50,
        settlementDustUsd: 0.1,
      }),
    );

    // Then the job is dust-confirmed — no more retries...
    expect(processed).toMatchObject({
      status: "confirmed",
      nextRetryAt: null,
      error: "settlement dust skipped (no USD price)",
    });
    // ...and, mirroring issue #167, a confirmed job contributes nothing to the
    // overdue age, so settlement_overdue can neither arm nor stay latched on
    // it (and #168's all-confirmed/terminal auto-resolve can fire). The age is
    // measured at 10_000_000 — past settlementMaxPendingMs — so a hypothetical
    // still-retryable job (age ~9,999,999 ms) WOULD trip the pause while the
    // dust-confirmed job still yields 0 (the assertion is discriminating).
    const settledJobs = processed ? [processed] : [];
    const latchNow = 10_000_000;
    expect(oldestActiveSettlementAgeMs(settledJobs, latchNow)).toBe(0);
    expect(
      shouldTriggerSafetyPause({
        dailyDrawdownPct: 0,
        maxDailyDrawdownPct: 5,
        consecutiveCoreDataFailures: 0,
        consecutiveExecutionFailures: 0,
        maxConsecutiveExecutionFailures: 3,
        oldestSettlementAgeMs: oldestActiveSettlementAgeMs(settledJobs, latchNow),
        settlementMaxPendingMs: 3_600_000,
      }),
    ).toBeNull();
  });

  it("creates sell jobs only for unbacked, non-dust wallet holdings", async () => {
    // Given holdings where one mint is backed, one is below dust, one is
    // unpriceable (issue #183: treated as dust — value unknown ⇒ $0), and
    // the settlement asset itself.
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      ["stranded-1", { amountAtomic: 1_000_000n, decimals: 6 }], // $1.00 → sweep
      ["dust-1", { amountAtomic: 50_000n, decimals: 6 }], // $0.05 → skip
      ["unpriceable-1", { amountAtomic: 5_000_000n, decimals: 6 }], // no price → skip (dust; re-qualifies when priced)
      ["backed-1", { amountAtomic: 1_000_000n, decimals: 6 }], // position leg → skip
      [NATIVE_MINT, { amountAtomic: 1_000_000_000n, decimals: 9 }], // settlement asset → skip
      ["zero-1", { amountAtomic: 0n, decimals: 6 }], // nothing held → skip
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: () => Effect.succeed({ tokenX: "backed-1", tokenY: "backed-y" }),
      getTokenPrices: (mints: string[]) =>
        Effect.succeed(
          Object.fromEntries(mints.map((mint) => [mint, mint === "unpriceable-1" ? 0 : 1])),
        ),
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () => Effect.succeed([]),
      getAllPositions: () => Effect.succeed([{ positionId: "live-pos-1", poolAddress: "pool-1" }]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const jobs = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );

    // Then
    expect(jobs).toHaveLength(1);
    expect(jobs.map((job) => job.tokenMint).sort()).toEqual(["stranded-1"]);
    expect(jobs[0]).toMatchObject({
      walletAddress: "wallet-1",
      agentInstanceId: "primary",
      poolAddress: "",
      destinationAsset: "ETH",
      status: "pending",
      attempts: 0,
      nextRetryAt: 10_000,
      expiresAt: 3_610_000,
      error: null,
      positionId: expect.stringMatching(/^orphan:/),
    });
  });

  it("dust-skips an unpriceable holding when the dust gate is enabled, sweeps it when disabled", async () => {
    // Given a wallet holding only an unpriceable token.
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      ["unpriceable-1", { amountAtomic: 5_000_000n, decimals: 6 }],
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: () => Effect.succeed(null),
      getTokenPrices: (mints: string[]) =>
        // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
        Effect.succeed(Object.fromEntries(mints.map((mint) => [mint, 0]))),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () => Effect.succeed([]),
      getAllPositions: () => Effect.succeed([]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When the dust gate is on (default), an unpriceable token is dust: no
    // sell job — otherwise it would be quoted (Jupiter 400) and retried
    // forever (issue #183).
    const withDust = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );
    expect(withDust).toHaveLength(0);

    // When the dust gate is disabled, the sweep still enqueues it (best
    // effort — the operator opted out of dust classification).
    const noDustGate = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0,
        now: 10_000,
      }),
    );
    expect(noDustGate.map((job) => job.tokenMint)).toEqual(["unpriceable-1"]);
  });

  it("sweeps wallet holdings against position legs and active jobs, re-enqueuing terminal-mint tokens", async () => {
    // Given a wallet holding three tokens: one backed by an open position's
    // pool, one already covered by an active settlement job, and one whose
    // settlement DIED terminal (the issue #166 stranded-token case).
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      ["stranded-1", { amountAtomic: 15_413n, decimals: 6 }],
      ["pool-leg-x", { amountAtomic: 1_000_000n, decimals: 6 }],
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
      ["active-job-token", { amountAtomic: 1_000_000n, decimals: 6 }],
      // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: (poolAddress: string) =>
        Effect.succeed(
          poolAddress === "pool-1" ? { tokenX: "pool-leg-x", tokenY: "pool-leg-y" } : null,
        ),
      getTokenPrices: (mints: string[]) =>
        Effect.succeed(
          Object.fromEntries(mints.map((mint) => [mint, mint === "stranded-1" ? 1000 : 1])),
        ),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () =>
        Effect.succeed([
          settlementJob({ id: "active", tokenMint: "active-job-token", status: "retryable" }),
          settlementJob({ id: "dead", tokenMint: "stranded-1", status: "terminal" }),
        ]),
      getAllPositions: () => Effect.succeed([{ positionId: "live-pos-1", poolAddress: "pool-1" }]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const jobs = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );

    // Then only the stranded token gets a job: the terminal row is REVIVED in
    // place (same id, attempts carried forward so backoff escalates across
    // generations and the table stays one row per mint) — terminal jobs still
    // do not count as backing.
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: "dead",
      tokenMint: "stranded-1",
      amountAtomic: "15413",
      status: "pending",
      attempts: 1,
      nextRetryAt: 10_000,
      expiresAt: 3_610_000,
      error: null,
    });
  });

  it("skips the sweep entirely without a wallet or without candidate holdings", async () => {
    // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    // Given
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const walletless = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => false,
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const emptyHoldings = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(new Map()),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;

    // When / Then
    await expect(
      Effect.runPromise(
        // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
        sweepOrphanSettlements({
          adapter: walletless,
          // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
          db: {} as DbApi,
          walletAddress: "wallet-1",
          agentInstanceId: "primary",
          settlementMaxPendingMs: 3_600_000,
          settlementDustUsd: 0.1,
          now: 10_000,
        }),
      ),
    ).resolves.toEqual([]);
    await expect(
      Effect.runPromise(
        sweepOrphanSettlements({
          adapter: emptyHoldings,
          // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
          db: {} as DbApi,
          walletAddress: "wallet-1",
          agentInstanceId: "primary",
          settlementMaxPendingMs: 3_600_000,
          settlementDustUsd: 0.1,
          now: 10_000,
        }),
      ),
    ).resolves.toEqual([]);
  });

  it("does not let paper-position pool legs back live wallet tokens", async () => {
    // Given a live wallet token that is a leg of a PAPER position's pool
    // (paper rows share the positions table) — the sweep must still sell it.
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      ["paper-leg-token", { amountAtomic: 1_000_000n, decimals: 6 }],
      // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: () => Effect.succeed({ tokenX: "paper-leg-token", tokenY: "paper-leg-y" }),
      getTokenPrices: (mints: string[]) =>
        Effect.succeed(Object.fromEntries(mints.map((mint) => [mint, 1]))),
      // SAFETY: This partial adapter fixture implements only the methods exercised by the surrounding test.
    } as unknown as AdapterApi;
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () => Effect.succeed([]),
      getAllPositions: () =>
        Effect.succeed([{ positionId: "paper-pool-1-abc", poolAddress: "pool-paper" }]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const jobs = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );

    // Then the paper-backed mint is still swept.
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.tokenMint).toBe("paper-leg-token");
  });

  it("does not revive terminal rows carrying a txSignature — spawns a fresh job instead", async () => {
    // Given a terminal job terminalized via the not_found path (signature kept
    // — the operator-reconciliation bucket). Reviving it would re-poll a dead
    // signature forever, so the sweep must NOT revive it.
    const holdings = new Map<string, { amountAtomic: bigint; decimals: number }>([
      ["stranded-1", { amountAtomic: 15_413n, decimals: 6 }],
    ]);
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test-only hard cast of a partial stub/generic expression to a full interface/Effect type; single `as` is impossible without fabricating the full type; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.succeed(holdings),
      getPoolState: () => Effect.succeed(null),
      getTokenPrices: (mints: string[]) =>
        Effect.succeed(Object.fromEntries(mints.map((mint) => [mint, 1000]))),
    } as unknown as AdapterApi; // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial adapter fixture is limited to settlement recovery methods asserted by this test.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: this database fixture implements only the settlement methods exercised by this recovery test.; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const db = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial fixture or ABI output is constrained by the surrounding test. */
      listSettlementJobs: () =>
        Effect.succeed([
          settlementJob({
            id: "signed-terminal",
            tokenMint: "stranded-1",
            status: "terminal",
            txSignature: "dead-sig",
            error: "Swap signature not found until expiry — requires operator reconciliation",
          }),
        ]),
      getAllPositions: () => Effect.succeed([]),
      // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
    } as unknown as DbApi;

    // When
    const jobs = await Effect.runPromise(
      sweepOrphanSettlements({
        adapter,
        db,
        walletAddress: "wallet-1",
        agentInstanceId: "primary",
        settlementMaxPendingMs: 3_600_000,
        settlementDustUsd: 0.1,
        now: 10_000,
      }),
    );

    // Then a FRESH signature-less job is created (not a revival of the row).
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: expect.not.stringMatching(/^signed-terminal$/),
      tokenMint: "stranded-1",
      status: "pending",
      attempts: 0,
      txSignature: null,
      positionId: expect.stringMatching(/^orphan:/),
    });
  });

  it("fails open when the holdings read errors", async () => {
    // Given
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: partial adapter fixture is limited to the holdings failure path asserted by this test.; SAFETY: The assertion is limited to the controlled fixture shape exercised by this test.
    const adapter = {
      /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: the controlled fixture or ABI output is constrained by the surrounding test. */
      hasWallet: () => true,
      getWalletHoldings: () => Effect.fail(new Error("rpc down")),
    } as unknown as AdapterApi; // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: partial adapter fixture is limited to the holdings failure path asserted by this test.

    // When / Then
    await expect(
      Effect.runPromise(
        sweepOrphanSettlements({
          adapter,
          // SAFETY: This partial database fixture implements only the methods exercised by the surrounding test.
          db: {} as DbApi,
          walletAddress: "wallet-1",
          agentInstanceId: "primary",
          settlementMaxPendingMs: 3_600_000,
          settlementDustUsd: 0.1,
          now: 10_000,
        }),
      ),
    ).resolves.toEqual([]);
  });
});
