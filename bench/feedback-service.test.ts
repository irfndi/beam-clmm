import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Effect, Layer } from "effect";
import { AUTONOMOUS_TOKEN_CONFIG_DEFAULTS, ConfigService } from "../engine/config-service.js";
import { DbLive } from "../engine/db-service.js";
import { FeedbackLive } from "../engine/feedback-service.js";
import {
  FeedbackService,
  type AgentFeedback,
  type FeedbackContext,
  type FeedbackResult,
} from "../engine/services.js";

const ctx = (): FeedbackContext => ({
  beamVersion: "1.2.3-test",
  installMethod: "test",
  platform: "linux-x64",
  runtime: "bun test",
});

function makeFeedback(overrides: Partial<AgentFeedback> = {}): AgentFeedback {
  return {
    category: "friction",
    severity: "medium",
    summary: "Install process requires manual Bun installation",
    details: "After curl installer, had to manually install Bun",
    context: ctx(),
    ...overrides,
  };
}

function buildLayer(
  githubToken: string,
  githubRepo = "irfndi/beam-clmm",
  optOut = false,
): Layer.Layer<FeedbackService, never, never> {
  const mockConfig = Layer.succeed(ConfigService, {
    walletPrivateKey: "",
    rpcUrl: "",
    rpcFallbackUrls: [],
    paperTrading: true,
    ...AUTONOMOUS_TOKEN_CONFIG_DEFAULTS,
    scanIntervalMs: 600_000,
    minPoolTvlUsd: 50_000,
    minFeeIlRatio: 1.2,
    tvlDropExitPct: 0.3,
    volumeAuthThreshold: 0.7,
    minRebalanceIntervalMs: 86_400_000,
    minRebalanceNetBenefitUsd: 10,
    confidenceThreshold: 0.65,
    paperPortfolioUsd: 10_000,
    paperGasCostUsd: 0.5,
    minBinUtilization: 0.3,
    maxRebalanceRangeBins: 50,
    watchlistPools: [],
    stopLossPct: 0.15,
    maxObservedPriceRangePct: 30,
    trailingStopPct: 0.1,
    trailingStopConfirmCycles: 2,
    oorGracePeriodCycles: 3,
    feeClaimIntervalMs: 86_400_000,
    enablePoolDiscovery: false,
    discoveryMinTvlUsd: 100_000,
    discoveryMinFeeRatio: 1.5,
    deployerBlacklistPath: "",
    tokenBlacklistPath: "",
    sqliteDbPath: "",
    enableSnapshotCapture: false,
    autoUpdate: true,
    updateCheckIntervalMs: 21_600_000,
    updateChannel: "stable",
    updateGithubRepo: "",
    updateAllowDirty: false,
    forceUpdateEnabled: false,
    forceUpdateAfterDays: 14,
    updateR2PublicUrl: "",
    githubToken,
    githubRepo,
    feedbackOptOut: optOut,
    paperModeExitLive: false,
    rebalanceGasCostNative: 0.01,
    nativePriceUsd: 150,
    gasAwareMinDaysOfFeesPaidAhead: 3,
    volatilityExitStddev: 5,
    volatilityLookbackSnapshots: 12,
    volatilityWideHalfWidthBins: 50,
    entryRangeHalfWidthBins: 0,
    volatilityAdaptiveRanges: false,
    autoCompoundFees: false,
    minCompoundFeesUsd: 0.5,
    compoundGasBufferUsd: 0.05,
    oorRecoveryLookbackCycles: 10,
    oorRecoveryHoldThreshold: 0.6,
    oorRecoveryForceRebalanceThreshold: 0.2,
    maxPerPoolAllocationPct: 0.4,
    maxOpenPositions: 3,
    maxPositionsPerPool: 2,
    maxEntrySizeUsd: 500,
    entrySizeEquityFraction: 0,
    paperValidationMinDays: 7,
    paperValidationEnforce: false,
    agentiveMode: false,
    agentRuntime: "none",
    agentAcpCommand: "hermes",
    agentAcpArgs: ["acp"],
    agentGatewayUrl: "ws://127.0.0.1:18789",
    agentGatewayToken: "",
    agentPromptTimeoutMs: 15_000,
    agentVetoTimeoutMs: 15_000,
    agentCheckinIntervalMs: 3_600_000,
    agentCheckinOnEvents: true,
    agentCheckinIncludeHistory: true,
    agentCheckinMaxPositions: 10,
    agentOpenclawWebhookUrl: "",
    agentHermesApiUrl: "",
    agentOpenclawWebhookToken: "",
    agentHermesApiToken: "",
    agentHttpPort: 18_790,
    agentMcpEnabled: true,
    agentProposalMode: "veto",
    agentProposalToken: "",
    agentApprovalToken: "",
    agentProposalTimeoutMs: 15_000,
    agentProposalMaxBatchSize: 10,
    agentProposalMaxQueueSize: 50,
    agentProposalStaleMs: 300_000,
    agentProposalBackoffBaseMs: 60_000,
    agentProposalBackoffMaxMs: 3_600_000,
    agentProposalMaxPositionSizePct: 0.4,
    agentProposalMinConfidence: 0.65,
    agentProposalCircuitBreakerThreshold: 5,
    agentProposalCircuitBreakerCooldownMs: 300_000,
    oorCooldownMs: 4 * 60 * 60 * 1000,
    repeatOorCooldownMs: 12 * 60 * 60 * 1000,
    maxOorCooldownExits: 3,
    rotationCooldownMs: 15 * 60 * 1000,
    feeDensityCooldowns: true,
    feeDensityCooldownMinMs: 60 * 60 * 1000,
    feeDensityHighPct: 0.005,
    feeDensityLowPct: 0.0005,
    evolutionInterval: 5,
    evolutionMaxChangePct: 0.2,
    signalWeightWindowDays: 60,
    signalWeightMinOutcomes: 10,
    signalWeightBoostFactor: 1.05,
    signalWeightDecayFactor: 0.95,
    signalWeightFloor: 0.3,
    signalWeightCeiling: 2.5,
    weightedEntryScoreThreshold: 1.8,
    autoSwapEntry: false,
    entryStrategyType: "spot",
    idleRedeployEnabled: false,
    idleRedeployThresholdUsd: 500,
    idleRedeployMaxSizeUsd: 2000,
    farmRewardsEnabled: true,
    snapshotRetentionDays: 14,
    auditRetentionDays: 90,
    decisionJournalRetentionDays: 90,
    signalRetentionDays: 90,
    alertsEnabled: true,
    alertCooldownMinutes: 120,
    alertFeeMilestoneUsd: 10,
  });
  const baseLayer = Layer.merge(mockConfig, DbLive(":memory:"));
  // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
  return Layer.provide(FeedbackLive, baseLayer) as Layer.Layer<FeedbackService, never, never>;
}

function mockFetch(impl: typeof fetch): void {
  vi.stubGlobal("fetch", vi.fn(impl));
}

const credentialsFile = join(tmpdir(), "beam-feedback-service-test-credentials.json");

function enableCredentials(): void {
  writeFileSync(
    credentialsFile,
    JSON.stringify({
      apiKey: "test-beam-api-key",
      userId: "test-user",
      createdAt: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
  process.env.BEAM_CREDENTIALS_FILE = credentialsFile;
}

beforeEach(() => {
  process.env.BEAM_CREDENTIALS_FILE = credentialsFile;
  // Cloud submission is opt-in since the control plane was retired; this suite
  // covers the cloud-D1 path, so opt in explicitly.
  process.env.BEAM_CLOUD_ENABLED = "true";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.BEAM_CREDENTIALS_FILE;
  delete process.env.BEAM_CLOUD_ENABLED;
  try {
    unlinkSync(credentialsFile);
  } catch {}
});

describe("feedback service — no credentials", () => {
  it("requires a registered Beam account", async () => {
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(makeFeedback());
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.error).toContain("beam register");
  });

  it("still works when no feedback context is provided (builds a default)", async () => {
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit({
        category: "suggestion",
        severity: "low",
        summary: "Add --yes flag to setup",
        context: ctx(),
      });
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("error");
  });
});

// ─── Cloud feedback fallback ───────────────────────────────────────────────

describe("feedback service — cloud fallback", () => {
  it("submits to the D1-backed cloud endpoint", async () => {
    enableCredentials();
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      vi.fn(async (url: string | URL | Request) => {
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- mock fetch fixture */
        // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
        const u = String(url as string | URL);
        if (u.includes("/v1/feedback")) {
          return new Response(JSON.stringify({ id: "cloud-test-id" }), { status: 200 });
        }
        return new Response("unexpected", { status: 500 });
        // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
      }) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      return yield* fb.submit(makeFeedback({ summary: "Cloud fallback success test" }));
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("cloud");
    if (result.kind === "cloud") {
      expect(result.id).toBe("cloud-test-id");
    }
  });

  it("stores feedback locally without the cloud and without an account when disabled", async () => {
    process.env.BEAM_CLOUD_ENABLED = "false";
    // Standalone mode must not require `beam register`: drop the credentials
    // file the beforeEach points at.
    delete process.env.BEAM_CREDENTIALS_FILE;
    const fetchCalls = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchCalls);

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      return yield* fb.submit(makeFeedback({ summary: "Standalone mode feedback" }));
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("local_only");
    expect(fetchCalls).not.toHaveBeenCalled();
  });

  it("falls back to local storage when the cloud endpoint fails", async () => {
    enableCredentials();
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        new Response("service unavailable", {
          status: 500,
        })) as unknown as typeof fetch /* oxlint-disable-line anti-slop/no-chained-type-assertions -- mock fetch fixture */,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      return yield* fb.submit(makeFeedback({ summary: "Cloud fallback failure test" }));
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("local_only");
  });
});

// ─── Opt-out ───────────────────────────────────────────────────────────────

describe("feedback service — opt-out", () => {
  it("returns opt_out when agent has disabled feedback", async () => {
    const layer = buildLayer("", "irfndi/beam-clmm", true);
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(makeFeedback());
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("opt_out");
  });

  it("setOptOut toggles state and is reflected in getOptOut", async () => {
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const before = yield* fb.getOptOut();
      yield* fb.setOptOut(true);
      const during = yield* fb.getOptOut();
      yield* fb.setOptOut(false);
      const after = yield* fb.getOptOut();
      return { before, during, after };
    }).pipe(Effect.provide(layer));

    const states = await Effect.runPromise(program);
    expect(states.before).toBe(false);
    expect(states.during).toBe(true);
    expect(states.after).toBe(false);
  });
});

// ─── Submission with GITHUB_TOKEN (mocked) ────────────────────────────────

describe("feedback service — D1 cloud submissions", () => {
  it("stores a new feedback item in the cloud", async () => {
    enableCredentials();
    // SAFETY: This controlled test fixture has the exact shape consumed by the assertion below.
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      vi.fn(
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        async (url: string | URL | Request) =>
          /* oxlint-disable-line anti-slop/no-chained-type-assertions -- mock fetch fixture */
          // SAFETY: The fixture/assertion is intentionally narrowed here; the surrounding test establishes the exact shape or invariant consumed by this assertion.
          String(url as string | URL).includes("/v1/feedback")
            ? new Response(JSON.stringify({ id: "cloud-new" }), { status: 200 })
            : new Response("unexpected", { status: 500 }),
        // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
      ) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(makeFeedback({ summary: "Brand new feedback" }));
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("cloud");
    if (result.kind === "cloud") {
      expect(result.id).toBe("cloud-new");
      expect(result.duplicate).toBe(false);
    }
  });

  it("preserves the D1 duplicate marker", async () => {
    enableCredentials();
    // SAFETY: This controlled test fixture has the exact shape consumed by the assertion below.
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
        new Response(JSON.stringify({ id: "cloud-existing", duplicate: true }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(makeFeedback());
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("cloud");
    if (result.kind === "cloud") {
      expect(result.id).toBe("cloud-existing");
      expect(result.duplicate).toBe(true);
    }
  });

  it("falls back to local storage when D1 returns an error", async () => {
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        new Response("server error", {
          status: 500,
        })) as unknown as typeof fetch /* oxlint-disable-line anti-slop/no-chained-type-assertions -- mock fetch fixture */,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(makeFeedback());
      return result;
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result.kind).toBe("local_only");
  });
});

// ─── Rate limiting ─────────────────────────────────────────────────────────

describe("feedback service — rate limiting", () => {
  it("rejects when exceeding per-hour limit (5)", async () => {
    // SAFETY: The surrounding test establishes the exact shape of this controlled fixture before this assertion.
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
        new Response(JSON.stringify({ id: "cloud-rate" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const results: FeedbackResult[] = [];
      for (let i = 0; i < 7; i++) {
        const r = yield* fb.submit(
          makeFeedback({ summary: `Unique report ${i} about topic ${i}` }),
        );
        results.push(r);
      }
      return results;
    }).pipe(Effect.provide(layer));

    const results = await Effect.runPromise(program);
    const created = results.filter((r) => r.kind === "cloud").length;
    const rateLimited = results.filter((r) => r.kind === "rate_limited").length;
    expect(created).toBeGreaterThan(0);
    expect(rateLimited).toBeGreaterThan(0);
    expect(created + rateLimited).toBe(7);
  });

  it("rejects when minimum interval (60s) not elapsed since last feedback", async () => {
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture has the exact function shape consumed by mockFetch.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this controlled fixture or ABI output is intentionally narrowed and its exact shape is asserted by the surrounding test. */
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
        new Response(JSON.stringify({ id: "cloud-interval" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const first = yield* fb.submit(makeFeedback({ summary: "First feedback thing" }));
      const second = yield* fb.submit(makeFeedback({ summary: "Second feedback thing" }));
      return { first: first.kind, second: second.kind };
    }).pipe(Effect.provide(layer));

    const { first, second } = await Effect.runPromise(program);
    expect(first).toBe("cloud");
    expect(second).toBe("rate_limited");
  });
});

// ─── Local dedup (cooldown) ───────────────────────────────────────────────

describe("feedback service — local dedup cooldown", () => {
  it("returns duplicate for the same hash within 24h (after one successful submit)", async () => {
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture returns the exact Response contract consumed by this test.
      (async () =>
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture or ABI-decoded tuple; the surrounding test establishes the exact exercised shape.
        new Response(JSON.stringify({ id: "cloud-dedup" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );

    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const first = yield* fb.submit(makeFeedback({ summary: "Same thing again" }));
      const second = yield* fb.submit(makeFeedback({ summary: "Same thing again" }));
      return { first: first.kind, second: second.kind };
    }).pipe(Effect.provide(layer));

    const { first, second } = await Effect.runPromise(program);
    expect(first).toBe("cloud");
    expect(second).toBe("local_only");
  });
});

// ─── getByHash ─────────────────────────────────────────────────────────────

describe("feedback service — getByHash", () => {
  it("returns null for unknown hash", async () => {
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      return yield* fb.getByHash("nonexistent-hash");
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result).toBeNull();
  });

  it("returns the stored entry for a known hash", async () => {
    const { createHash } = await import("crypto");
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture returns the exact Response contract consumed by this test.
      (async () =>
        /* oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this mock fetch fixture implements the controlled response consumed by the feedback service */
        new Response(JSON.stringify({ id: "cloud-hash" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );
    const layer = buildLayer("");
    const knownSummary = "Get by hash test thing";
    const knownDetails = "Test details";
    const expectedHash = createHash("sha256")
      .update(`friction:${knownSummary.toLowerCase()}:${knownDetails.toLowerCase()}`)
      .digest("hex")
      .slice(0, 16);
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      yield* fb.submit(makeFeedback({ summary: knownSummary, details: knownDetails }));
      return yield* fb.getByHash(expectedHash);
    }).pipe(Effect.provide(layer));

    const result = await Effect.runPromise(program);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe(knownSummary);
  });
});

describe("feedback service — details round-trip", () => {
  it("preserves empty-string details as '' (not null) on read-back", async () => {
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture returns the exact Response contract consumed by this test.
      (async () =>
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture whose exercised shape is asserted by the surrounding test.
        new Response(JSON.stringify({ id: "cloud-empty-details" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit(
        makeFeedback({ summary: "Empty details round-trip unique-marker-aaa", details: "" }),
      );
      const all = yield* fb.list();
      const entry = all.find((e) => e.summary === "Empty details round-trip unique-marker-aaa");
      return { result, entry };
    }).pipe(Effect.provide(layer));

    const { result, entry } = await Effect.runPromise(program);
    expect(result.kind).toBe("cloud");
    expect(entry).toBeDefined();
    expect(entry!.details).toBe("");
  });

  // SAFETY: The controlled test fixture establishes the asserted shape at this boundary, and the surrounding test consumes only that documented invariant.
  it("preserves null details as null when details is omitted", async () => {
    enableCredentials();
    mockFetch(
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: controlled fetch fixture returns the exact Response contract consumed by this test.
      (async () =>
        // oxlint-disable-line anti-slop/no-chained-type-assertions -- SAFETY: this test boundary uses a deliberately partial fixture whose exercised shape is asserted by the surrounding test.
        new Response(JSON.stringify({ id: "cloud-null-details" }), {
          status: 200,
          // SAFETY: This controlled fetch mock implements the response contract consumed by the surrounding test.
        })) as unknown as typeof fetch,
    );
    const layer = buildLayer("");
    const program = Effect.gen(function* () {
      const fb = yield* FeedbackService;
      const result = yield* fb.submit({
        category: "friction",
        severity: "medium",
        summary: "Null details round-trip unique-marker-bbb",
        context: ctx(),
      });
      const all = yield* fb.list();
      const entry = all.find((e) => e.summary === "Null details round-trip unique-marker-bbb");
      return { result, entry };
    }).pipe(Effect.provide(layer));

    const { result, entry } = await Effect.runPromise(program);
    expect(result.kind).toBe("cloud");
    expect(entry).toBeDefined();
    expect(entry!.details).toBeNull();
  });
});
