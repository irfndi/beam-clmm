import { describe, it, expect, beforeAll } from "vitest";
import fs from "fs";
import path from "path";
import { Effect, Layer } from "effect";
import { AuditLive } from "../engine/audit-service.js";
import { AuditService } from "../engine/services.js";
import { DbLive } from "../engine/db-service.js";

const tmpDir = path.resolve("bench/tmp-audit");

describe("AuditService", () => {
  beforeAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
  });

  function makeLayer() {
    return Layer.provide(AuditLive, DbLive(":memory:"));
  }

  function makeRecord(
    overrides: Partial<{ action: string; confidence: number; timestamp: number }> = {},
  ) {
    return {
      timestamp: overrides.timestamp ?? Date.now(),
      cycleId: "cycle-1",
      poolAddress: "Pool111111111111111111111111111111111111111",
      action: overrides.action ?? "ENTER",
      confidence: overrides.confidence ?? 0.8,
      reasoning: "test",
      riskResult: { approved: true, reason: "ok" },
      executed: true,
      paperTrading: true,
    };
  }

  function run<T, E, R, E2>(effect: Effect.Effect<T, E, R>, layer: Layer.Layer<R, E2, never>): T {
    return Effect.runSync(Effect.provide(effect, layer));
  }

  // Scoped layers: one provide per test — the DbLive finalizer closes the
  // handle when the provided effect completes, so a service captured from
  // an earlier provide must not be reused across provides.
  it("records a decision", () => {
    const recent = run(
      Effect.gen(function* () {
        const api = yield* AuditService;
        yield* api.recordDecision(makeRecord());
        return yield* api.getRecentDecisions(10);
      }),
      makeLayer(),
    );
    expect(recent).toHaveLength(1);
    expect(recent[0]!.action).toBe("ENTER");
  });

  it("returns recent decisions in reverse order", () => {
    const recent = run(
      Effect.gen(function* () {
        const api = yield* AuditService;
        yield* api.recordDecision(makeRecord({ action: "ENTER", timestamp: 1 }));
        yield* api.recordDecision(makeRecord({ action: "HOLD", timestamp: 2 }));
        return yield* api.getRecentDecisions(10);
      }),
      makeLayer(),
    );
    expect(recent).toHaveLength(2);
    expect(recent[0]!.action).toBe("HOLD");
    expect(recent[1]!.action).toBe("ENTER");
  });

  it("limits results", () => {
    const recent = run(
      Effect.gen(function* () {
        const api = yield* AuditService;
        for (let i = 0; i < 5; i++) {
          yield* api.recordDecision(makeRecord());
        }
        return yield* api.getRecentDecisions(2);
      }),
      makeLayer(),
    );
    expect(recent).toHaveLength(2);
  });

  it("keeps same-cycle same-millisecond decisions unique", () => {
    const recent = run(
      Effect.gen(function* () {
        const api = yield* AuditService;
        const record = makeRecord({ timestamp: 1234 });
        yield* api.recordDecision(record);
        yield* api.recordDecision(record);
        return yield* api.getRecentDecisions(10);
      }),
      makeLayer(),
    );
    expect(recent).toHaveLength(2);
  });

  it("returns empty array when no records", () => {
    const layer = makeLayer();
    const recent = run(
      Effect.gen(function* () {
        const api = yield* AuditService;
        return yield* api.getRecentDecisions(10);
      }),
      layer,
    );
    expect(recent).toHaveLength(0);
  });
});
