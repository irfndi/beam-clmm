import { describe, it, expect, beforeEach } from "vitest";
import { Effect, Layer } from "effect";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DbLive } from "../engine/db-service.js";
import { createDatabase } from "../engine/db.js";
import type { PositionRecord } from "../engine/db-service.js";
import { DbService, type DbApi } from "../engine/services.js";

type AuditRecord = Parameters<DbApi["saveAudit"]>[0];
import type { SettlementJobRecord } from "../engine/types.js";

function run<T, R>(effect: Effect.Effect<T, Error, R>, layer: Layer.Layer<R, never, never>): T {
  // SAFETY: the provided layer discharges the effect environment.
  return Effect.runSync(Effect.provide(effect, layer) as Effect.Effect<T, Error, never>);
}

function makePosition(poolAddress: string, paperExitedAt: number | null = null): PositionRecord {
  return {
    positionId: `paper-${poolAddress}`,
    poolAddress,
    positionPubKey: null,
    depositedUsd: 1000,
    currentValueUsd: 1000,
    tokenXSymbol: "SOL",
    tokenYSymbol: "USDC",
    activeBinId: 5000,
    lowerBinId: 4980,
    upperBinId: 5020,
    timestamp: Date.now(),
    outOfRangeSince: null,
    oorCycleCount: 0,
    lastFeeClaimAt: Date.now(),
    trailingStopThreshold: null,
    highestValueUsd: null,
    lastRebalanceAt: 0,
    paperExitedAt,
    entrySignalTimestamp: null,
    entrySignalSnapshotId: null,
    entryPriceUsd: null,
    entryAmountXUsd: null,
    entryAmountYUsd: null,
    cumulativeFeesClaimedUsd: 0,
    cumulativeRewardsClaimedUsd: 0,
    closedAt: null,
    realizedPnlUsd: null,
  };
}

describe("DbService — paper-exit tracking", () => {
  beforeEach(() => {
    // Each test gets a fresh in-memory SQLite database via DbLive(":memory:").
  });

  it("saves a position with paperExitedAt=null and round-trips it as null", () => {
    const layer = DbLive(":memory:");
    const pos = makePosition("PoolA", null);

    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(pos);
        return yield* db.getPosition(pos.positionId);
      }),
      layer,
    );

    expect(result).not.toBeNull();
    expect(result!.paperExitedAt).toBeNull();
  });

  it("markPaperExited sets paperExitedAt to a recent timestamp", () => {
    const layer = DbLive(":memory:");
    const pos = makePosition("PoolB", null);
    const before = Date.now();

    const after = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(pos);
        yield* db.markPaperExited(pos.positionId);
        return yield* db.getPosition(pos.positionId);
      }),
      layer,
    );

    expect(after).not.toBeNull();
    expect(after!.paperExitedAt).not.toBeNull();
    expect(after!.paperExitedAt!).toBeGreaterThanOrEqual(before);
    expect(after!.paperExitedAt!).toBeLessThanOrEqual(Date.now());
  });

  it("getAllPositions excludes paper-exited positions", () => {
    const layer = DbLive(":memory:");

    const all = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(makePosition("PoolActive1"));
        yield* db.savePosition(makePosition("PoolActive2"));
        yield* db.savePosition(makePosition("PoolExited1"));
        yield* db.savePosition(makePosition("PoolExited2"));
        yield* db.markPaperExited("paper-PoolExited1");
        yield* db.markPaperExited("paper-PoolExited2");
        return yield* db.getAllPositions();
      }),
      layer,
    );

    const addresses = all.map((p) => p.poolAddress).sort();
    expect(addresses).toEqual(["PoolActive1", "PoolActive2"]);
  });

  it("getPaperExitedPositions returns only paper-exited positions, most recent first", () => {
    const layer = DbLive(":memory:");

    const exited = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(makePosition("PoolActive"));
        yield* db.savePosition(makePosition("PoolOld", 1000));
        yield* db.savePosition(makePosition("PoolNew", 2000));
        return yield* db.getPaperExitedPositions();
      }),
      layer,
    );

    expect(exited).toHaveLength(2);
    expect(exited[0]!.poolAddress).toBe("PoolNew");
    expect(exited[1]!.poolAddress).toBe("PoolOld");
    for (const pos of exited) {
      expect(pos.paperExitedAt).not.toBeNull();
    }
  });

  it("getPosition still returns paper-exited positions (so the startup warning can see them)", () => {
    const layer = DbLive(":memory:");

    const retrieved = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(makePosition("PoolExited"));
        yield* db.markPaperExited("paper-PoolExited");
        return yield* db.getPosition("paper-PoolExited");
      }),
      layer,
    );

    expect(retrieved).not.toBeNull();
    expect(retrieved!.paperExitedAt).not.toBeNull();
  });

  it("markPaperExited on a non-existent pool is a silent no-op", () => {
    const layer = DbLive(":memory:");

    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.markPaperExited("NonExistentPool");
        return yield* db.getPaperExitedPositions();
      }),
      layer,
    );

    expect(result).toEqual([]);
  });

  it("getPaperExitedPositions returns empty array when no positions are paper-exited", () => {
    const layer = DbLive(":memory:");

    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(makePosition("PoolActive1"));
        yield* db.savePosition(makePosition("PoolActive2"));
        return yield* db.getPaperExitedPositions();
      }),
      layer,
    );

    expect(result).toEqual([]);
  });
});

describe("DbService — atomic settlement finalization", () => {
  it("closes the position and finalizes every settlement job in one operation", () => {
    const layer = DbLive(":memory:");
    const position = makePosition("PoolAtomic");
    const settlement: SettlementJobRecord = {
      id: "settlement-atomic",
      walletAddress: "wallet-1",
      agentInstanceId: "primary",
      positionId: position.positionId,
      poolAddress: position.poolAddress,
      tokenMint: "mint-1",
      amountAtomic: "1000000",
      destinationAsset: "ETH",
      status: "confirmed",
      attempts: 1,
      nextRetryAt: null,
      txSignature: "signature-1",
      confirmedOutputAtomic: "900000000",
      outputUsd: 90,
      executionCostUsd: 1,
      finalizedAt: null,
      realizedPnlUsd: null,
      expiresAt: 100_000,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    };

    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.savePosition(position);
        yield* db.saveSettlementJob(settlement);
        yield* db.finalizeSettlementGroup({
          positionId: position.positionId,
          realizedPnlUsd: -10,
          jobIds: [settlement.id],
          finalizedAt: 10_000,
          signalSnapshotId: null,
        });
        return {
          position: yield* db.getPosition(position.positionId),
          settlement: yield* db.getSettlementJob(settlement.id),
        };
      }),
      layer,
    );

    expect(result.position?.closedAt).toBe(10_000);
    expect(result.position?.realizedPnlUsd).toBe(-10);
    expect(result.settlement?.finalizedAt).toBe(10_000);
    expect(result.settlement?.realizedPnlUsd).toBe(-10);
  });
});

describe("DbService — setMetadataBatch (Gemini review)", () => {
  it("writes all entries in a single transaction", () => {
    const layer = DbLive(":memory:");
    run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.setMetadataBatch([
          { key: "paperTradingDaysAccumulated", value: "5" },
          { key: "paperTradingLastDayIso", value: "2026-07-01" },
        ]);
        const days = yield* db.getMetadata("paperTradingDaysAccumulated");
        const lastDay = yield* db.getMetadata("paperTradingLastDayIso");
        expect(days).toBe("5");
        expect(lastDay).toBe("2026-07-01");
      }),
      layer,
    );
  });

  it("overwrites existing keys (INSERT OR REPLACE)", () => {
    const layer = DbLive(":memory:");
    run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.setMetadata("counter", "1");
        yield* db.setMetadataBatch([
          { key: "counter", value: "2" },
          { key: "other", value: "x" },
        ]);
        const counter = yield* db.getMetadata("counter");
        const other = yield* db.getMetadata("other");
        expect(counter).toBe("2");
        expect(other).toBe("x");
      }),
      layer,
    );
  });

  it("handles empty array without error", () => {
    const layer = DbLive(":memory:");
    run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.setMetadataBatch([]);
      }),
      layer,
    );
  });

  it("rolls back the entire batch when a mid-batch entry fails (atomicity)", () => {
    const layer = DbLive(":memory:");
    run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.setMetadata("preexisting", "untouched");
        const result = yield* db
          .setMetadataBatch([
            { key: "first", value: "would_persist_if_no_rollback" },
            // SAFETY: a non-string key deliberately exercises the rollback path.
            // SAFETY: a non-string key deliberately exercises the rollback path.
            { key: Symbol("bad") as never, value: "triggers_failure" },
            { key: "third", value: "never_reached" },
          ])
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        const first = yield* db.getMetadata("first");
        const third = yield* db.getMetadata("third");
        const preexisting = yield* db.getMetadata("preexisting");
        expect(first).toBeNull();
        expect(third).toBeNull();
        expect(preexisting).toBe("untouched");
      }),
      layer,
    );
  });
});

// ─── getObservedPriceRange (measured-volatility gate input) ───────────────────

function makeSnapshot(poolAddress: string, timestamp: number, currentPrice: number) {
  return {
    poolAddress,
    timestamp,
    activeBinId: 5000,
    tvlUsd: 100_000,
    volume24hUsd: 50_000,
    fees24hUsd: 100,
    apr: 42,
    currentPrice,
    binStep: 10,
    tokenXSymbol: "TOKEN",
    tokenYSymbol: "USDG",
    binArray: { lowerBinId: 5000, upperBinId: 5000, bins: [], activeBinId: 5000 },
  };
}

describe("DbService — getObservedPriceRange", () => {
  it("computes the full-range % and sample count over the window", () => {
    const layer = DbLive(":memory:");
    const now = 1_000_000_000;
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        for (const [ts, price] of [
          [now - 3_600_000, 1.0],
          [now - 1_800_000, 1.48],
          [now - 900_000, 1.2],
        ] as const) {
          yield* db.saveSnapshot(makeSnapshot("PoolA", ts, price));
        }
        return yield* db.getObservedPriceRange("PoolA", now - 86_400_000, now);
      }),
      layer,
    );
    expect(result).not.toBeNull();
    expect(result?.samples).toBe(3);
    expect(result?.rangePct).toBeCloseTo(48, 6);
  });

  it("returns null when the window has no snapshots", () => {
    const layer = DbLive(":memory:");
    const now = 1_000_000_000;
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.saveSnapshot(makeSnapshot("PoolA", now - 90_000_000, 1.0));
        return yield* db.getObservedPriceRange("PoolA", now - 86_400_000, now);
      }),
      layer,
    );
    expect(result).toBeNull();
  });

  it("ignores non-positive prices and other pools", () => {
    const layer = DbLive(":memory:");
    const now = 1_000_000_000;
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.saveSnapshot(makeSnapshot("PoolA", now - 3_600_000, 0));
        yield* db.saveSnapshot(makeSnapshot("PoolB", now - 1_800_000, 2.0));
        yield* db.saveSnapshot(makeSnapshot("PoolA", now - 900_000, 1.0));
        return yield* db.getObservedPriceRange("PoolA", now - 86_400_000, now);
      }),
      layer,
    );
    expect(result?.samples).toBe(1);
    expect(result?.rangePct).toBe(0);
  });
});

describe("DbService — getRecentSnapshots", () => {
  it("returns the most recent ≤limit rows in-window, ascending (slice(-limit) parity)", () => {
    const layer = DbLive(":memory:");
    const now = 1_000_000_000;
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        for (let i = 0; i < 10; i++) {
          yield* db.saveSnapshot(makeSnapshot("PoolA", now - i * 1000, 1.0 + i));
        }
        yield* db.saveSnapshot(makeSnapshot("PoolA", now - 86_400_000, 9.9)); // out of window below
        const recent = yield* db.getRecentSnapshots!("PoolA", now - 60_000, now, 3);
        const all = yield* db.getSnapshots("PoolA", now - 60_000, now);
        return { recent, tail: all.slice(-3) };
      }),
      layer,
    );
    expect(result.recent.map((s) => s.timestamp)).toEqual(result.tail.map((s) => s.timestamp));
    expect(result.recent).toHaveLength(3);
  });

  it("returns fewer than limit when the window has fewer rows, and [] for limit 0", () => {
    const layer = DbLive(":memory:");
    const now = 1_000_000_000;
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.saveSnapshot(makeSnapshot("PoolA", now - 1000, 1.0));
        const two = yield* db.getRecentSnapshots!("PoolA", now - 60_000, now, 5);
        const zero = yield* db.getRecentSnapshots!("PoolA", now - 60_000, now, 0);
        return { two: two.length, zero: zero.length };
      }),
      layer,
    );
    expect(result).toEqual({ two: 1, zero: 0 });
  });
});

describe("DbService — retention pruning", () => {
  const auditRow = (overrides: Partial<AuditRecord> = {}): AuditRecord => ({
    id: "a1",
    timestamp: 1_000,
    cycleId: "c1",
    poolAddress: "PoolA",
    action: "HOLD",
    confidence: 0.5,
    reasoning: "r",
    metricsJson: null,
    riskResultJson: null,
    executed: false,
    paperTrading: true,
    txSignature: null,
    error: null,
    ...overrides,
  });

  it("pruneAuditRows deletes only old non-executed error-free rows", () => {
    const layer = DbLive(":memory:");
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.saveAudit(auditRow({ id: "old-hold" }));
        yield* db.saveAudit(auditRow({ id: "old-executed", executed: true }));
        yield* db.saveAudit(auditRow({ id: "old-error", error: "boom" }));
        yield* db.saveAudit(auditRow({ id: "recent", timestamp: 999_999_999 }));
        const pruned = yield* db.pruneAuditRows(500_000);
        const remaining = yield* db.getRecentAudit(10);
        return { pruned, ids: remaining.map((r) => r.id).sort() };
      }),
      layer,
    );
    expect(result.pruned).toBe(1);
    expect(result.ids).toEqual(["old-error", "old-executed", "recent"]);
  });

  it("pruneDecisionJournal and pruneSignalSnapshots delete rows older than cutoff", () => {
    const layer = DbLive(":memory:");
    const result = run(
      Effect.gen(function* () {
        const db = yield* DbService;
        yield* db.saveDecisionJournal({
          id: "j-old",
          timestamp: 1_000,
          cycleId: "c1",
          poolAddress: "PoolA",
          positionId: null,
          engine: "legacy",
          kind: "proposed",
          action: "HOLD",
          confidence: 0.5,
          reasoning: "r",
          evUsd: null,
          costUsd: null,
          minSizeUsd: null,
          regime: null,
          factsJson: null,
          signalsJson: null,
          decisionJson: null,
        });
        yield* db.saveDecisionJournal({
          id: "j-new",
          timestamp: 999_999_999,
          cycleId: "c2",
          poolAddress: "PoolA",
          positionId: null,
          engine: "legacy",
          kind: "proposed",
          action: "HOLD",
          confidence: 0.5,
          reasoning: "r",
          evUsd: null,
          costUsd: null,
          minSizeUsd: null,
          regime: null,
          factsJson: null,
          signalsJson: null,
          decisionJson: null,
        });
        yield* db.saveSignalSnapshot({
          poolAddress: "PoolA",
          timestamp: 1_000,
          feeIlRatio: 1,
          volumeAuthenticity: 0.5,
          binUtilization: 0.5,
          tvlUsd: 100,
          tvlVelocity: 0,
          volatilityStddev: 0.1,
          binStep: 60,
          action: "HOLD",
          confidence: 0.5,
        });
        const journalPruned = yield* db.pruneDecisionJournal(500_000);
        const signalPruned = yield* db.pruneSignalSnapshots(500_000);
        const journal = yield* db.getRecentDecisionJournal(10);
        return { journalPruned, signalPruned, journalIds: journal.map((j) => j.id) };
      }),
      layer,
    );
    expect(result.journalPruned).toBe(1);
    expect(result.signalPruned).toBe(1);
    expect(result.journalIds).toEqual(["j-new"]);
  });
});

describe("DbLive lifecycle", () => {
  it("closes the database handle when the layer scope exits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "beam-db-close-"));
    const dbPath = path.join(dir, "close-test.db");
    try {
      const layer = DbLive(dbPath);
      const captured: Database[] = [];
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* DbService;
          // SAFETY: DbLive exposes the raw bun:sqlite handle as DbApi.db.
          captured.push(db.db as Database);
          yield* db.saveAudit({
            id: "close-1",
            timestamp: 1_000,
            cycleId: "c1",
            poolAddress: "PoolA",
            action: "HOLD",
            confidence: 0.5,
            reasoning: "r",
            metricsJson: null,
            riskResultJson: null,
            executed: false,
            paperTrading: true,
            txSignature: null,
            error: null,
          });
        }).pipe(Effect.provide(layer)),
      );
      // Scope exited → finalizer closed the handle; further reads throw.
      expect(captured).toHaveLength(1);
      expect(() => captured[0]!.query("SELECT 1").get()).toThrow();

      // Reopening the same file works and the pre-close write persisted.
      const reopened = createDatabase(dbPath);
      // SAFETY: COUNT(*) always returns one numeric `n` column.
      const row = reopened.query("SELECT COUNT(*) AS n FROM audit").get() as { readonly n: number };
      expect(row.n).toBe(1);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
