/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-runtime-typeof, anti-slop/no-conditional-empty-object-spread */

import { Cause, Config, Effect, Fiber, Layer } from "effect";
import { ConfigService, ConfigLive, type AppConfig } from "./config-service.js";
import { AdapterLive, usdToAtomic, WETH9 } from "./adapter-service.js";
import { StrategyLive } from "./strategy-service.js";
import { MemoryLive } from "./memory-service.js";
import { assessMarketStress, assessStressZScore } from "./market-stress.js";
import { annualizedVarianceFromSnapshots, estimateLvrEdge } from "./lvr-estimator.js";
import {
  RiskLive,
  evaluateAgentProposal,
  evaluateAgentRebalanceCapitalGates,
  evaluateGasGate,
  evaluatePerPoolAllocation,
  evaluatePaperValidation,
  type PerPoolAllocationResult,
} from "./risk-service.js";
import {
  computeBinVolatilityStddev,
  isFeedDeadTvlRead,
  isHighVolatility,
  recommendBinRangeForVolatility,
  recommendAsymmetricBinRange,
  recommendStrategyMode,
  resolveRangeHalfWidth,
  estimateRecoveryProbability,
  shouldHoldForRecovery,
  evolveThresholds,
  computeSignalWeights,
  weightedEntryScore,
} from "./strategy-service.js";
import type { EvolvableThresholds } from "./strategy-service.js";
import { BlacklistLive } from "./blacklist-service.js";
import { AuditLive } from "./audit-service.js";
import { ScreenerLive } from "./screener-service.js";
import { DbLive } from "./db-service.js";
import { DecisionLive } from "./decision-service.js";
import { RevenueConfigServiceLive } from "./revenue-config-service.js";
import { AgentStateMutable, initialSnapshot, type PositionSnapshot } from "./state-service.js";
import { McpServerLive } from "./mcp-server.js";
import { HttpStatusServerLive } from "./http-status-server.js";
import { shouldDiscoverPools } from "./pool-policy.js";
import { advanceScreenedCandidates } from "./candidate-discovery.js";
import {
  gateAndRankMarketPools,
  type MarketGateConfig,
  type MarketPoolRank,
} from "./market-gate.js";
import { positionGoneEvent, transitionCandidate } from "./candidate-policy.js";
import { getBeamUserConfigDir } from "./paths.js";
import { isCloudEnabled } from "./cloud-switch.js";

import { checkForAutoUpdate } from "./update-check.js";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { PositionRecord } from "./db-service.js";
import { compareDecisions } from "./decision-journal.js";
import { adoptRuleDecision, type AdoptionResult } from "./decision-adoption.js";
import {
  baseCandidateViolation,
  entrySizeFromConfig,
  evaluateEntryGates,
  feeGasFloorViolation,
  feeIlFloorViolation,
  type EntryGateInput,
} from "./entry-gates.js";
import {
  buildDecideInput,
  type EconomicsVerdict,
  type ShadowInput,
  type ShadowOutput,
} from "./decision-shadow.js";
import {
  computeClmmValueUsd,
  computeHodlValueUsd,
  computeRealizedPnlUsd,
  computeNetRealizedPnlUsd,
} from "./pnl.js";
import type { ClaimedReward } from "./rewards.js";
import { errorReporter } from "./error-reporter.js";
import {
  BlacklistError,
  ConfigError,
  DiscoverPoolsError,
  underlyingErrorMessage,
} from "./errors.js";
import {
  GAS_TOP_UP_STABLECOIN,
  NATIVE_GAS_TOP_UP_THRESHOLD_WEI,
  MIN_NATIVE_FOR_GAS_WEI,
  MIN_NATIVE_FOR_ENTRY_WEI,
  NATIVE_MINT,
  STABLECOIN_MINT,
} from "./constants.js";
import {
  computeEntrySizeUsd,
  computeIdleRedeploySizeUsd,
  ENTRY_SIZE_FLOOR_USD,
} from "./entry-sizing.js";
import {
  AdapterService,
  DecisionService,
  StrategyService,
  MemoryService,
  RiskService,
  BlacklistService,
  AuditService,
  ScreenerService,
  DbService,
  RevenueConfigService,
  AgentService,
  AgentStateService,
  McpServerService,
  HttpStatusServerService,
  GeckoTerminalService,
  KrystalService,
  PythPriceService,
  AlertService,
  CopySignalService,
  type AdapterApi,
  type DbApi,
  type MemoryApi,
  type RiskResult,
  type ScreenedPool,
  type DiscoveredPool,
  type TokenPriceEvidence,
  type DecisionRecord,
  type StrategyApi,
  type RevenueConfigApi,
  type AgentStateApi,
} from "./services.js";
import { GeckoTerminalLive, enrichPoolFromGecko } from "./gecko-terminal-service.js";
import { enrichPoolFromDefiLlama, getDefiLlamaPoolStats } from "./defillama-service.js";
import {
  KrystalLive,
  enrichPoolFromKrystal,
  krystalStatsToDiscoveredPool,
} from "./krystal-service.js";
import { PythPriceLive } from "./pyth-price-service.js";
import { AlertLive } from "./alert-service.js";
import {
  detectDepegAndLiquidityDrain,
  type DepegLiquiditySignals,
} from "./depeg-liquidity-detector.js";
import { consultTokenRisks, type TokenRiskSignal } from "./token-risk-service.js";
import { CopySignalLive, applyCopySignalBoost } from "./copy-trading-signals.js";
import { evaluateFallenAngelDiscovery } from "./fallen-angel-discovery.js";
import { identifyAssetMint } from "./fallen-angel-service.js";
import { buildTpLadder, evaluateTpLadder, parseTpLadder, serializeTpLadder } from "./tp-ladder.js";
import { getGeckoPoolOhlcv, type GeckoOhlcvSignals } from "./gecko-ohlcv-service.js";
import {
  challengePoolScore,
  challengeRangeFromVolatility,
  challengeRotationSignal,
  challengeYieldBelowExitThreshold,
  avgFeeYieldPct,
} from "./challenge-strategy.js";
import { applyMinRangePct, floorRangeToMinPct } from "./range-floor.js";
import { entryBudgetWei } from "./gas-reserve.js";
import { feePersistence } from "./fee-persistence.js";
import { createTokenRiskProber, type TokenRiskVerdict } from "./evm-token-risk.js";
import {
  evaluateRotation,
  observeRotationPair,
  rotationPairKey,
  estimateNetFeeVelocityUsdPerDay,
  type Seat,
  type Challenger,
  type RotationConfig,
} from "./rotation-controller.js";
import { createPublicClient, http, type Address } from "viem";
import { getRugCheckReport, type RugCheckReport } from "./rugcheck-service.js";
import type {
  AgentDecision,
  AgentProposal,
  AgentProposalMode,
  AgentCycle,
  BinArray,
  EntryStrategyMode,
  PoolMetrics,
  PoolSnapshot,
  PoolState,
  Position,
  RebalanceParams,
  SignalWeights,
  ActionType,
  AutonomousTokenMode,
  ExecutionOperationRecord,
  SettlementJobRecord,
  TokenCandidateRecord,
  MemoryEntry,
} from "./types.js";
import { isFeeMeasuredStatsSource } from "./types.js";

import type {
  AgentPositionState,
  AgentRuntimeAlert,
  AgentRuntimeCheckin,
} from "./agent-transport.js";
import { randomUUID } from "crypto";
import { AgentLive, AgentNoOp } from "./agent-service.js";
import { createLogger } from "./logger.js";
import { createFeeExecution, type FeeExecutionAdapter } from "./fee-execution.js";
import { createScanCycle, type IdleRedeployCandidate } from "./scan-cycle.js";
import {
  buildOperatorStatus,
  portfolioStatusFromPositions,
  positionStatusesFromRecords,
  type OperatorStatus,
} from "./operator-status.js";
import { getCurrentVersion } from "./version.js";
import {
  isInsufficientTokenBalanceError,
  nextEntryFailureBackoff,
  type EntryFailureBackoff,
} from "./entry-backoff.js";
import {
  nextProposalBackoff,
  isProposalBackoffActive,
  ProposalCircuitBreaker,
  type ProposalBackoff,
} from "./proposal-backoff.js";
import { computeCooldownForExit } from "./cooldown.js";
import {
  loadDailyEquityBaseline,
  oldestActiveSettlementAgeMs,
  persistDailyEquityBaseline,
  processSettlementJobs,
  safetyPauseBlockReason,
  shouldAutoResolveDailyDrawdownPause,
  shouldAutoResolveExecutionFailuresPause,
  decayExecutionFailureCounter,
  shouldTriggerSafetyPause,
  sweepOrphanSettlements,
} from "./autonomous-runtime.js";
import { routeProbeAmountAtomic } from "./route-probe.js";
import {
  estimateEntrySolLamports,
  freeEntrySolLamports,
  hasNativeSolLeg,
} from "./entry-sol-budget.js";

// ── Local owner contracts for return values / dynamic metadata ─────────────
/** Spacing-aligned bin range (each bin is a 1.0001 step). */
interface BinRange {
  lowerBinId: number;
  upperBinId: number;
}

/** Open-position book counts for a pool. */
interface PositionCounts {
  open: number;
  pool: number;
}

/** Extra metadata recorded on an EXIT position event when withdrawal/tx data is partial. */
type ExitMetadataRaw = {
  withdrawnXAtomic?: string | undefined;
  withdrawnYAtomic?: string | undefined;
  pendingFeeXAtomic?: string | undefined;
  pendingFeeYAtomic?: string | undefined;
};
/** EXIT-event metadata: realized PnL plus optional unresolved-pricing detail. */
type ExitMetadata = {
  realizedPnlUsd: number | null;
  pricing?: "unresolved";
  lastMarkUsd?: number;
  raw?: ExitMetadataRaw;
};

/** Decoded Beam Cloud credentials file (external user JSON; fields guarded at read). */
type CredentialsFile = { apiKey?: unknown };

const logger = createLogger("program");
const idleRedeployLogger = createLogger("idle-redeploy");
const statusLogger = createLogger("engine-status");
/** Last successful schedule of a running heartbeat (throttle cloud D1 writes). */
let lastEngineStatusReportAt = 0;

/**
 * Run a DB persistence effect, logging (not swallowing) failures so a desync
 * between in-memory trackedPositions and SQLite is observable. Best-effort by
 * design — reconcilePositions and the on-chain record are the backstop — but
 * silent loss of a capital-state write is a reliability gap.
 */
function persist<T>(
  label: string,
  effect: Effect.Effect<T, Error, never>,
): Effect.Effect<void, never, never> {
  return Effect.catch(effect, (err) =>
    Effect.sync(() =>
      logger.warn(
        `DB persistence failed for ${label}: ${err instanceof Error ? err.message : String(err)}`,
      ),
    ),
  );
}

/**
 * Read the Beam Cloud API key from the on-disk credentials file. Returns null
 * when the user has not registered — a normal condition, not an error, so status
 * reporting simply no-ops.
 */
const readEngineStatusApiKey = (): string | null => {
  try {
    const credentialsFile = join(getBeamUserConfigDir(), "credentials.json");
    if (!existsSync(credentialsFile)) return null;
    // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
    const value = JSON.parse(readFileSync(credentialsFile, "utf-8")) as CredentialsFile;
    if (typeof value === "object" && value !== null && typeof value.apiKey === "string") {
      return value.apiKey;
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * Post the engine's current status to the Beam Cloud API so the Telegram bot's
 * /status and /portfolio commands can serve real data. Runs fully inside the
 * Effect boundary (filesystem read + HTTP request) and never fails — a missing
 * API key or a transient network error is logged and swallowed so it can never
 * block the scan cycle or the shutdown path. Mirrors the fire-and-forget
 * `reportFeeCollection` reporting pattern in this file.
 */
function postEngineStatus(
  status: "running" | "stopped",
  positions: number,
  unrealizedPnlUsd: number,
  decisions?: ReadonlyArray<{
    poolAddress: string;
    action: string;
    confidence: number;
    reasoning: string;
    executed: boolean;
  }>,
  trades?: ReadonlyArray<{
    id: string;
    poolAddress: string;
    side: "open" | "closed";
    depositedUsd: number;
    valueUsd: number;
    pnlUsd: number;
    feesUsd: number;
    openedAt: number;
    exitedAt: number | null;
  }>,
  // Wallet equity (cash + position marks) — the compounding baseline for the
  // challenge. `peakEquityUsd` is the hard-floor denominator, so the operator
  // surface can show equity vs peak in one number.
  equityUsd?: number,
  peakEquityUsd?: number,
  // Canonical operator snapshot (same model the local HTTP server and CLI
  // serve). Stored inside the cloud report's details JSON; legacy scalar
  // fields above stay for older bot/API consumers.
  snapshot?: OperatorStatus,
): Effect.Effect<void> {
  const DEFAULT_API_BASE_URL = "https://beam-api.irfndi.workers.dev";
  const TIMEOUT_MS = 5_000;
  // Standalone mode: no cloud control plane, so nothing to report to. Checked
  // before the throttle so a disabled agent never touches the credentials file.
  if (!isCloudEnabled()) return Effect.void;
  // Cap cloud heartbeats: per-cycle POSTs were the main D1/CPU cost driver on
  // the API worker. Stopped reports always go through so Telegram sees halt.
  const MIN_RUNNING_REPORT_INTERVAL_MS = 5 * 60 * 1000;
  const now = Date.now();
  if (status === "running" && now - lastEngineStatusReportAt < MIN_RUNNING_REPORT_INTERVAL_MS) {
    return Effect.void;
  }
  lastEngineStatusReportAt = now;
  return Effect.gen(function* () {
    const baseUrl = process.env.BEAM_API_URL ?? DEFAULT_API_BASE_URL;
    const apiKey = yield* Effect.sync(readEngineStatusApiKey);
    if (apiKey == null) return;
    const response = yield* Effect.tryPromise(() =>
      fetch(`${baseUrl}/v1/agent-status/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          status,
          positions,
          pnl: unrealizedPnlUsd,
          decisions,
          trades,
          equityUsd,
          challengePeakEquityUsd: peakEquityUsd,
          ...(snapshot !== undefined ? { snapshot } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      statusLogger.warn("Engine status report rejected", { status: response.status });
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => statusLogger.warn("Engine status report failed", { cause: String(cause) })),
    ),
  );
}

/**
 * How far back to look for a previous pool snapshot when computing TVL
 * velocity / IL drift. Wide enough to survive a day of downtime; the query is
 * indexed on (pool_address, timestamp) so this stays cheap.
 */
const PREVIOUS_SNAPSHOT_WINDOW_MS = 26 * 60 * 60 * 1000;

/** How often pool_snapshots pruning runs (rows older than the retention window are deleted). */
const SNAPSHOT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Persist at most one pool snapshot per five-minute UTC bucket. */
const SNAPSHOT_BUCKET_MS = 5 * 60 * 1000;

export function snapshotBucketTimestamp(timestamp: number): number {
  return Math.floor(timestamp / SNAPSHOT_BUCKET_MS) * SNAPSHOT_BUCKET_MS;
}

// Re-export for callers/tests that historically imported the floor from program.
export { floorRangeToMinPct } from "./range-floor.js";

/**
 * Collapse a pool's snapshot series into one fees24hUsd value per UTC day
 * (last snapshot of each day wins — snapshots arrive chronologically). The
 * result feeds feePersistence (rule 2: fees must recur across several days).
 */
export function dailyFeeSeriesUsd(
  snapshots: ReadonlyArray<{ readonly timestamp: number; readonly fees24hUsd: number }>,
): Array<number | null> {
  const byDay = new Map<number, number>();
  for (const s of snapshots) {
    const day = Math.floor(s.timestamp / 86_400_000);
    byDay.set(day, s.fees24hUsd);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([, fees]) => fees);
}

export function isProposalStale(proposal: AgentProposal, staleMs: number, now: number): boolean {
  return now > proposal.proposedAt + staleMs || now > proposal.expiresAt;
}

export function shouldHoldForSupervisedApproval(
  agentiveMode: boolean,
  mode: AgentProposalMode,
  approvedProposalApplied: boolean,
  action: ActionType,
): boolean {
  // ENTER and REBALANCE deploy or reposition capital, so supervised mode requires
  // an approved proposal for them. HOLD is a no-op, and deterministic EXITs are
  // operator-configured safety actions (stop-loss / trailing stop) that the
  // engine keeps final authority over — gating them would delay loss-cutting
  // exits while the operator is offline.
  return (
    agentiveMode &&
    mode === "supervised" &&
    !approvedProposalApplied &&
    (action === "ENTER" || action === "REBALANCE")
  );
}

/** Derive the advisor-facing position snapshot for a decision that targets an
 *  open position. Unrealized PnL mirrors pnl.ts:
 *  value + fees claimed + rewards claimed − deposited (cost basis). */
export function toAgentPositionState(pos: PositionRecord, now: number): AgentPositionState {
  return {
    positionId: pos.positionId,
    valueUsd: pos.currentValueUsd,
    depositedUsd: pos.depositedUsd,
    unrealizedPnlUsd:
      pos.currentValueUsd +
      pos.cumulativeFeesClaimedUsd +
      pos.cumulativeRewardsClaimedUsd -
      pos.depositedUsd,
    feesClaimedUsd: pos.cumulativeFeesClaimedUsd,
    rewardsClaimedUsd: pos.cumulativeRewardsClaimedUsd,
    outOfRangeSinceMs: pos.outOfRangeSince,
    oorCycleCount: pos.oorCycleCount,
    hoursOutOfRange:
      pos.outOfRangeSince === null ? null : Math.max(0, now - pos.outOfRangeSince) / 3_600_000,
    // Clamp against future timestamps (clock skew) — mirrors pnl.ts's
    // Math.max(0, nowMs - openedAtMs).
    hoursHeld: Math.max(0, now - pos.timestamp) / 3_600_000,
    activeBinId: pos.activeBinId,
    lowerBinId: pos.lowerBinId,
    upperBinId: pos.upperBinId,
    entryPriceUsd: pos.entryPriceUsd,
    highestValueUsd: pos.highestValueUsd,
    lastRebalanceAtMs: pos.lastRebalanceAt,
  };
}

// Consume an applied queued proposal only once its outcome is final: after
// successful execution, or when the applied decision is a non-executing HOLD.
// Failed executions retain the proposal so it can be retried on a later cycle.
// Risk-engine denials are handled separately (reject + drop) before this runs.
export const finalizeAppliedProposal = (
  agentState: Pick<AgentStateApi, "dequeueProposals">,
  appliedQueuedProposalId: string | undefined,
  executed: boolean,
  action: ActionType,
): Effect.Effect<void> =>
  appliedQueuedProposalId !== undefined && (executed || action === "HOLD")
    ? agentState.dequeueProposals([appliedQueuedProposalId]).pipe(Effect.ignore)
    : Effect.void;

/**
 * True when an applied proposal changes executable behavior vs the deterministic
 * decision. Pure echoes (preserve-original no-ops) should not arm proposal
 * backoff when risk later rejects the unchanged decision. When
 * confidenceThreshold is provided, a confidence nudge inside the epsilon that
 * crosses the gate still counts — it flips the risk outcome.
 */
export function decisionChangesExecutableBehavior(
  before: AgentDecision,
  after: AgentDecision,
  confidenceThreshold?: number,
): boolean {
  if (before.action !== after.action) return true;
  if (Math.abs(before.confidence - after.confidence) >= 0.005) return true;
  if (
    confidenceThreshold !== undefined &&
    before.confidence >= confidenceThreshold !== after.confidence >= confidenceThreshold
  ) {
    return true;
  }
  if ((before.positionSizeUsd ?? undefined) !== (after.positionSizeUsd ?? undefined)) {
    return true;
  }
  const beforeParams = before.rebalanceParams;
  const afterParams = after.rebalanceParams;
  if (beforeParams === undefined && afterParams === undefined) return false;
  if (beforeParams === undefined || afterParams === undefined) return true;
  // Slippage is intentionally excluded, mirroring rebalanceParamsEqual in
  // risk-service.ts: proposals hardcode slippageBps 0 while deterministic
  // decisions use 50, and execution never reads it.
  return (
    beforeParams.newLowerBinId !== afterParams.newLowerBinId ||
    beforeParams.newUpperBinId !== afterParams.newUpperBinId
  );
}

/**
 * True when two rebalance param values are functionally equivalent.
 * Slippage is intentionally excluded (proposals hardcode 0, deterministic
 * decisions use 50, execution never reads it) — keep in sync with
 * rebalanceParamsEqual in risk-service.ts.
 */
const rebalanceParamsEquivalent = (
  a: RebalanceParams | undefined,
  b: RebalanceParams | undefined,
): boolean => {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.newLowerBinId === b.newLowerBinId && a.newUpperBinId === b.newUpperBinId;
};

/**
 * Counterpart to recordAppliedProposalRiskDenial for the approval side: any
 * validated proposal that survives risk evaluation is a usable advisor
 * response, so clear per-pool backoff and reset the circuit breaker —
 * including no-op echoes.
 */
export const recordAppliedProposalRiskApproval = (args: {
  readonly proposalValidated: boolean;
  readonly proposalBackoff: Map<string, ProposalBackoff>;
  readonly recordCircuitSuccess: () => void;
  readonly poolAddress: string;
}): void => {
  if (!args.proposalValidated) return;
  args.proposalBackoff.delete(args.poolAddress);
  args.recordCircuitSuccess();
};

/**
 * Whether a risk denial after an applied proposal should arm proposal backoff
 * / circuit failure. If the proposal changed executable behavior (action,
 * position size, bin range), the advisor is penalized. If it only changed
 * confidence, re-evaluate the pre-apply deterministic decision: penalize only
 * when the deterministic decision would have been approved, i.e. the nudge
 * caused the denial.
 */
export const shouldPenalizeAppliedProposalDenial = (args: {
  readonly appliedAgentProposal: boolean;
  readonly preApplyDecision: AgentDecision | undefined;
  readonly appliedDecision: AgentDecision;
  readonly isPreApplyRiskApproved: () => boolean;
}): boolean => {
  if (!args.appliedAgentProposal || args.preApplyDecision === undefined) {
    return args.appliedAgentProposal;
  }
  const executableParamsUnchanged =
    args.preApplyDecision.action === args.appliedDecision.action &&
    (args.preApplyDecision.positionSizeUsd ?? undefined) ===
      (args.appliedDecision.positionSizeUsd ?? undefined) &&
    rebalanceParamsEquivalent(
      args.preApplyDecision.rebalanceParams,
      args.appliedDecision.rebalanceParams,
    );
  return !executableParamsUnchanged || args.isPreApplyRiskApproved();
};

/**
 * Records sticky risk denials after an applied agent proposal when the advisor
 * should be penalized (`penalizeAdvisor`). Backoff / circuit failure is only
 * armed when penalization is warranted; queued proposals are always rejected
 * so they are not re-selected until TTL prune. Transient execution failures
 * still retry via finalizeAppliedProposal.
 */
export const recordAppliedProposalRiskDenial = (
  agentState: Pick<AgentStateApi, "rejectProposal">,
  args: {
    readonly penalizeAdvisor: boolean;
    readonly appliedQueuedProposalId: string | undefined;
    readonly proposalBackoff: Map<string, ProposalBackoff>;
    readonly recordCircuitFailure: ((now: number) => void) | undefined;
    readonly poolAddress: string;
    readonly now: number;
    readonly backoff: { readonly baseMs: number; readonly maxMs: number };
  },
): Effect.Effect<void> => {
  if (!args.penalizeAdvisor && args.appliedQueuedProposalId === undefined) {
    return Effect.void;
  }
  if (args.penalizeAdvisor) {
    args.proposalBackoff.set(
      args.poolAddress,
      nextProposalBackoff(args.proposalBackoff.get(args.poolAddress), args.now, args.backoff),
    );
    args.recordCircuitFailure?.(args.now);
  }
  if (args.appliedQueuedProposalId === undefined) {
    return Effect.void;
  }
  return agentState.rejectProposal(args.appliedQueuedProposalId).pipe(Effect.ignore);
};

/** True when the agent runtime can actually send a sync proposal prompt. */
export function hasSyncProposalTransport(status: { readonly transport: string | null }): boolean {
  return status.transport !== null && status.transport !== "alert-only";
}

// ─── Position value estimation (fallback mark) ─────────────────
//
// The PRIMARY live mark is the real on-chain position value from the
// adapter (`getPositionValueUsd`: actual X/Y bin holdings priced at the
// token mints — captures genuine IL). This function is the FAIL-OPEN
// fallback used when the position account cannot be read, a leg is
// unpriceable, or the position is paper (no on-chain account). It is
// deliberately price-anchored (the HODL revaluation of the recorded entry
// legs) and NEVER the old bin-drift heuristic (`deposited ×
// (1 − 0.5 × driftPct)`), which fabricated 10-40% "drawdowns" from
// sub-1% price moves and fired the trailing stop every cycle. A fallback
// that cannot price simply returns the cost basis — a flat mark never
// invents a loss.

export function estimatePositionValue(pos: PositionRecord, pool: PoolState): number {
  const entryPriceUsd = pos.entryPriceUsd;
  if (
    entryPriceUsd != null &&
    entryPriceUsd > 0 &&
    Number.isFinite(pool.currentPrice) &&
    pool.currentPrice > 0
  ) {
    // Prefer the exact CLMM LP mark (square-root range math) so paper
    // positions reflect real impermanent loss — including the one-sided /
    // out-of-range regime where the LP is 100% of one token and IL keeps
    // growing while HODL appreciates. Only applied when the entry price is
    // inside the range (the real case: a position is opened at the active
    // tick); a degenerate fixture whose range is far from the entry price
    // falls back to the HODL revaluation below.
    const Pa = Math.pow(1.0001, pos.lowerBinId);
    const Pb = Math.pow(1.0001, pos.upperBinId);
    const entryInRange = Pa < entryPriceUsd && entryPriceUsd < Pb;
    const clmm = entryInRange
      ? computeClmmValueUsd({
          depositedUsd: pos.depositedUsd,
          entryPriceUsd,
          lowerBinId: pos.lowerBinId,
          upperBinId: pos.upperBinId,
          currentPriceUsd: pool.currentPrice,
        })
      : null;
    if (clmm !== null && Number.isFinite(clmm) && clmm > 0) return clmm;
    const hodl = computeHodlValueUsd(
      pos.entryAmountXUsd != null ? pos.entryAmountXUsd : 0,
      pos.entryAmountYUsd != null ? pos.entryAmountYUsd : 0,
      entryPriceUsd,
      pool.currentPrice,
    );
    if (hodl !== null && Number.isFinite(hodl) && hodl > 0) return hodl;
  }
  return pos.depositedUsd;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Paper notional-fee accrual for one cycle (A4 paper/live parity). A paper
 * position never claims on-chain, so it accrues its proportional share of the
 * pool's REAL 24h fees while the active bin sits in range. Pure and guard-first:
 * heuristic pools (fees24h null/NaN/<=0) and dead TVL accrue 0 — never
 * fabricate. The elapsed window resolves to one scan interval on the first
 * cycle for a position, and is capped at 2× the scan interval afterwards so a
 * long downtime cannot dump a lump of fees into a single cycle. `inRange` is a
 * binary gate (active bin inside [lower, upper]), not a partial weight.
 */
export function computePaperFeeAccrualUsd(input: {
  readonly fees24hUsd: number | null | undefined;
  readonly tvlUsd: number;
  readonly depositedUsd: number;
  readonly activeBinId: number;
  readonly lowerBinId: number;
  readonly upperBinId: number;
  readonly firstCycle: boolean;
  readonly elapsedMs: number;
  readonly scanIntervalMs: number;
}): number {
  const fees24hUsd = input.fees24hUsd;
  if (!(input.tvlUsd > 0)) return 0;
  if (fees24hUsd == null || !Number.isFinite(fees24hUsd) || fees24hUsd <= 0) return 0;
  const dtMs = input.firstCycle
    ? input.scanIntervalMs
    : Math.min(Math.max(input.elapsedMs, 0), 2 * input.scanIntervalMs);
  if (!(dtMs > 0)) return 0;
  const tvlShare = Math.min(input.depositedUsd / input.tvlUsd, 1);
  const inRange =
    input.activeBinId >= input.lowerBinId && input.activeBinId <= input.upperBinId ? 1 : 0;
  return fees24hUsd * tvlShare * inRange * (dtMs / DAY_MS);
}

export interface RebalanceBenefitEstimate {
  readonly estimatedFeesUsd: number;
  readonly estimatedCostUsd: number;
  readonly netBenefitUsd: number;
  readonly source: "sdk-simulation" | "pool-heuristic";
}

/**
 * Paper-mode rebalance benefit. There is no on-chain position to simulate in
 * paper mode, so the gate uses a pool-level fee-share heuristic; it influences
 * simulated decisions only and never moves capital.
 */
export function estimatePaperRebalanceBenefit(args: {
  fees24hUsd: number;
  newLowerBinId: number;
  newUpperBinId: number;
}): RebalanceBenefitEstimate {
  const rangeWidth = Math.max(args.newUpperBinId - args.newLowerBinId, 0);
  const feeCaptureRatio = Math.min(rangeWidth / 100, 1.0);
  const estimatedFeesUsd = args.fees24hUsd * feeCaptureRatio;
  const estimatedCostUsd = 0.5; // nominal simulated tx cost — paper pays no real gas/rent
  return {
    estimatedFeesUsd,
    estimatedCostUsd,
    netBenefitUsd: estimatedFeesUsd - estimatedCostUsd,
    source: "pool-heuristic",
  };
}

/**
 * Live-mode rebalance benefit. Until a real on-chain atomic-rebalance
 * simulation is implemented (`adapter.simulateRebalance` is reserved for it),
 // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
 * live mode uses the same pool-level fee-share heuristic as paper mode but
 * with the real rebalance gas cost instead of the paper $0.5 placeholder.
 * Forward-looking only: fees a new range would capture over 24h minus the
 * cost of the rebalance. Claimable fees already owed are deliberately
 * excluded — they are collected on any exit and must not drive range churn.
 */
export function estimateLiveRebalanceBenefit(args: {
  fees24hUsd: number;
  newLowerBinId: number;
  newUpperBinId: number;
  rebalanceGasCostUsd: number;
}): RebalanceBenefitEstimate {
  const rangeWidth = Math.max(args.newUpperBinId - args.newLowerBinId, 0);
  const feeCaptureRatio = Math.min(rangeWidth / 100, 1.0);
  const estimatedFeesUsd = args.fees24hUsd * feeCaptureRatio;
  const estimatedCostUsd = Math.max(args.rebalanceGasCostUsd, 0);
  return {
    estimatedFeesUsd,
    estimatedCostUsd,
    netBenefitUsd: estimatedFeesUsd - estimatedCostUsd,
    source: "pool-heuristic",
  };
}

type PositionReconcileResult = {
  succeeded: boolean;
  unresolvedPoolAddresses: ReadonlySet<string>;
  adoptedPoolAddresses: ReadonlyArray<string>;
};

function toRiskPosition(pos: PositionRecord): Position {
  return {
    id: pos.positionId,
    poolAddress: pos.poolAddress,
    poolName: `${pos.tokenXSymbol}/${pos.tokenYSymbol}`,
    lowerBinId: pos.lowerBinId,
    upperBinId: pos.upperBinId,
    liquidityShares: 0n,
    depositedUsd: pos.depositedUsd,
    currentValueUsd: pos.currentValueUsd,
    unrealizedPnlUsd: pos.currentValueUsd - pos.depositedUsd,
    feesEarnedUsd: 0,
    openedAt: pos.timestamp,
  };
}

/** All tracked positions on a pool — a pool may hold several (tight+wide pairs). */
export function positionsForPool(
  trackedPositions: Map<string, PositionRecord>,
  poolAddress: string,
): PositionRecord[] {
  const out: PositionRecord[] = [];
  for (const pos of trackedPositions.values()) {
    if (pos.poolAddress === poolAddress) out.push(pos);
  }
  return out;
}

/**
 * The strategy's OWN-book counts for the ENTER count caps: engine-opened
 * positions only. Adopted external positions (pubkey set + depositedUsd 0 —
 * the wallet's pre-existing book) and paper-exited blocker rows must not
 * consume the compounding cadence — a wallet that already holds 16 positions
 * would otherwise reject every new ENTER with "16/4 max open positions".
 * Exposure-based gates (allocation %, portfolio value) still count adopted
 * positions via the full openPositions list; only the COUNT caps use this.
 */
export function ownBookPositionCounts(
  trackedPositions: Map<string, PositionRecord>,
  poolAddress: string,
  includePaper = true,
): PositionCounts {
  let open = 0;
  let pool = 0;
  for (const pos of trackedPositions.values()) {
    if (pos.paperExitedAt != null) continue; // closed/blocker rows
    // Paper rows are not real positions in LIVE mode — a stray paper run's
    // fake book must not consume the live position cap (it once blocked all
    // ENTERs with 'Max open positions reached (4/4)').
    if (pos.positionPubKey == null && !includePaper) continue;
    if (pos.positionPubKey != null && pos.depositedUsd <= 0) continue; // adopted external
    open += 1;
    if (pos.poolAddress === poolAddress) pool += 1;
  }
  return { open, pool };
}

/** Mean age of tracked positions in minutes (0 when none open). */
export function avgTrackedPositionAgeMin(
  trackedPositions: Map<string, PositionRecord>,
  now: number,
): number {
  if (trackedPositions.size === 0) return 0;
  let totalMs = 0;
  for (const pos of trackedPositions.values()) totalMs += now - pos.timestamp;
  return totalMs / trackedPositions.size / 60_000;
}

/**
 * Idle-redeploy confidence (P2 3654054423 + follow-up 3655288403): repo
 * doctrine (AGENTS.md §decision-loop) gives a modeled/fabricated fee/IL ratio
 * NO vote in an ENTER gate in EITHER direction. gecko candidates reach the pass
 * with feeIlRatioKnown=false (their fee figure is a binStep base-rate MODEL on
 * real volume), so the fee term is applied ONLY when the ratio is measured
 * (datapi) — exactly how weightedEntryScore drops its fee term when
 * feeIlRatioKnown is false. A modeled ratio can neither RAISE nor LOWER
 * redeploy confidence.
 *
 * An absent fee signal must neither HELP nor BLOCK a qualified candidate. A
 * flat fail-closed 0.5 sat below the default CONFIDENCE_THRESHOLD=0.65 and
 * rejected EVERY gecko candidate (gecko qualifies on measured volume/TVL +
 * on-chain bin utilization, never on fees). So when fee/IL is unknown the
 * confidence is derived from the signals that ARE known — measured volume
 * authenticity and on-chain bin utilization — while the modeled fee stays
 * silent. Known signals vote; the modeled fee does not.
 */
export function computeIdleRedeployConfidence(args: {
  readonly feeIlRatio: number;
  readonly feeIlRatioKnown: boolean;
  readonly volumeAuthenticity: number;
  readonly volumeAuthenticityKnown: boolean;
  readonly binUtilization: number;
  readonly binUtilizationKnown: boolean;
}): number {
  if (args.feeIlRatioKnown) {
    return Math.min(0.5 + args.feeIlRatio * 0.05, 0.85);
  }
  let confidence = 0.5;
  if (args.volumeAuthenticityKnown) {
    confidence += 0.1 + Math.max(0, args.volumeAuthenticity - 0.8) * 0.25;
  }
  if (args.binUtilizationKnown) {
    confidence += 0.05 + args.binUtilization * 0.1;
  }
  return Math.min(Math.max(confidence, 0), 0.85);
}

/**
 * The position a decision acts on. Explicit positionId wins; an untargeted
 * decision resolves to the pool's position only when exactly one exists —
 * with several, ambiguity fails closed (undefined) rather than hitting the
 * wrong row.
 */
function resolveTargetPosition(
  trackedPositions: Map<string, PositionRecord>,
  decision: AgentDecision,
): PositionRecord | undefined {
  if (decision.positionId !== undefined) {
    return trackedPositions.get(decision.positionId);
  }
  const poolPositions = positionsForPool(trackedPositions, decision.poolAddress);
  return poolPositions.length === 1 ? poolPositions[0] : undefined;
}

function isTrackedPositionGone(
  positionPubKey: string | null,
  liveByPubkey: ReadonlyMap<string, unknown>,
): boolean {
  return !!positionPubKey && !liveByPubkey.has(positionPubKey);
}

interface OwedAmounts {
  readonly owedX: bigint;
  readonly owedY: bigint;
}
function owedAmounts(
  onChain: { readonly tokensOwedX?: bigint; readonly tokensOwedY?: bigint } | undefined,
): OwedAmounts {
  return { owedX: onChain?.tokensOwedX ?? 0n, owedY: onChain?.tokensOwedY ?? 0n };
}

function hasUnclaimedOwedFees(owedX: bigint, owedY: bigint): boolean {
  return owedX > 0n || owedY > 0n;
}

function isRangeDrifted(
  trackedLower: number,
  trackedUpper: number,
  onChainLower: number,
  onChainUpper: number,
): boolean {
  return trackedLower !== onChainLower || trackedUpper !== onChainUpper;
}

function isOrphanPool(
  poolAddress: string,
  watchedPoolSet: ReadonlySet<string>,
  adoptedPoolAddresses: ReadonlySet<string>,
): boolean {
  return !watchedPoolSet.has(poolAddress) && !adoptedPoolAddresses.has(poolAddress);
}

export function reconcilePositions(
  adapter: AdapterApi,
  db: DbApi,
  memory: MemoryApi,
  trackedPositions: Map<string, PositionRecord>,
  poolsToScan: ReadonlyArray<string>,
): Effect.Effect<PositionReconcileResult> {
  return Effect.gen(function* () {
    if (!adapter.hasWallet()) {
      return {
        succeeded: true,
        unresolvedPoolAddresses: new Set<string>(),
        adoptedPoolAddresses: [],
      };
    }
    const walletAddress = adapter.getWalletAddress();
    if (!walletAddress) {
      return {
        succeeded: true,
        unresolvedPoolAddresses: new Set<string>(),
        adoptedPoolAddresses: [],
      };
    }

    const onChainPositions = yield* adapter.getAllWalletPositions(walletAddress).pipe(
      Effect.catch((err) => {
        console.error("Reconcile: failed to fetch on-chain positions — skipping", {
          err: String(err),
        });
        return Effect.succeed(null);
      }),
    );

    if (onChainPositions === null) {
      return {
        succeeded: false,
        unresolvedPoolAddresses: new Set(poolsToScan),
        adoptedPoolAddresses: [],
      };
    }

    // Match by position identity, not pool: a pool can hold several positions
    // (tight+wide pairs), so per-pool matching would conflate siblings.
    const watchedPoolSet = new Set(poolsToScan);
    const unresolvedPoolAddresses = new Set<string>();
    const adoptedPoolAddresses = new Set<string>();

    // Empty shells: the wallet's 16/17 positions had liquidity 0 (fully
    // drained, NFT never burned) — the engine was churning them with zero-fee
    // claims and rebalances for nothing. Only positions with on-chain
    // liquidity are real. Shells stay in the wallet (the owner can burn them
    // for gas refunds) but leave tracking entirely.
    const liveOnChain = onChainPositions.filter((p) => p.liquidityShares > 0n);
    const liveByPubkey = new Map(liveOnChain.map((p) => [p.positionPubKey, p]));
    // ALL on-chain positions (incl. shells) — the owed-fee lookup for drops.
    const onChainByPubkey = new Map(onChainPositions.map((p) => [p.positionPubKey, p]));

    for (const [positionId, pos] of trackedPositions) {
      if (isTrackedPositionGone(pos.positionPubKey, liveByPubkey)) {
        // A liquidity-0 shell can still hold claimable owed fees — never
        // abandon them silently. The on-chain read knows the owed amounts;
        // warn with them so the operator can claim manually.
        const { owedX, owedY } = owedAmounts(onChainByPubkey.get(pos.positionPubKey!));
        if (hasUnclaimedOwedFees(owedX, owedY)) {
          console.warn(
            `Reconcile: dropping position ${positionId} with UNCLAIMED owed fees ` +
              `${owedX.toString()}/${owedY.toString()} on ${pos.poolAddress} — claim manually before burning`,
          );
        }
        console.warn(
          `Reconciling: position ${positionId} on ${pos.poolAddress} no longer has on-chain liquidity (gone or emptied shell) — removing from tracking`,
        );
        trackedPositions.delete(positionId);
        yield* persist(`deletePosition ${positionId}`, db.deletePosition(positionId));
        yield* memory
          .upsert({
            category: "warning",
            content: `Position ${positionId} on ${pos.poolAddress} was closed externally or is an empty shell (liquidity 0). Removed from tracking.`,
            poolAddress: pos.poolAddress,
          })
          .pipe(Effect.ignore);
      }
    }

    for (const onChainPos of liveOnChain) {
      const tracked = trackedPositions.get(onChainPos.positionPubKey);
      if (tracked) {
        // A tracked position whose on-chain range moved under the same pubkey
        // (e.g. an externally-executed rebalance, or an atomic rebalance whose
        // confirmation errored after landing) — sync the record back to the
        // real range instead of deciding on stale bins.
        if (
          isRangeDrifted(
            tracked.lowerBinId,
            tracked.upperBinId,
            onChainPos.lowerBinId,
            onChainPos.upperBinId,
          )
        ) {
          console.warn(
            `Reconciling: position ${onChainPos.positionPubKey} on ${onChainPos.poolAddress} range drifted on-chain (${tracked.lowerBinId}-${tracked.upperBinId} → ${onChainPos.lowerBinId}-${onChainPos.upperBinId}) — syncing record`,
          );
          const updated: PositionRecord = {
            ...tracked,
            lowerBinId: onChainPos.lowerBinId,
            upperBinId: onChainPos.upperBinId,
          };
          trackedPositions.set(onChainPos.positionPubKey, updated);
          yield* persist(`savePosition ${updated.positionId}`, db.savePosition(updated));
          yield* memory
            .upsert({
              category: "warning",
              content: `Position ${onChainPos.positionPubKey} on ${onChainPos.poolAddress} range synced to on-chain state (${onChainPos.lowerBinId}-${onChainPos.upperBinId}).`,
              poolAddress: onChainPos.poolAddress,
            })
            .pipe(Effect.ignore);
        }
        continue;
      }
      // Adopt ANY on-chain position the DB doesn't track — even on a pool
      // outside the scan set (safety audit: an unwatched orphan position has
      // no exit gates, no fee claims, no stop-loss = unmanaged capital at
      // full market risk). Add the pool to the scan set so it gets managed.
      if (isOrphanPool(onChainPos.poolAddress, watchedPoolSet, adoptedPoolAddresses)) {
        adoptedPoolAddresses.add(onChainPos.poolAddress);
        logger.warn(
          "Reconcile: adopting orphan position on unwatched pool — adding pool to scan set",
          {
            pool: onChainPos.poolAddress,
          },
        );
      }
      {
        console.warn(
          `Reconciling: discovered external position ${onChainPos.positionPubKey} in ${onChainPos.poolAddress} — adding to tracking`,
        );
        const pool = yield* adapter.getPoolState(onChainPos.poolAddress).pipe(
          Effect.catch((err) => {
            console.error("Reconcile: failed to fetch pool state for external position", {
              pool: onChainPos.poolAddress,
              err: String(err),
            });
            unresolvedPoolAddresses.add(onChainPos.poolAddress);
            return Effect.succeed(null);
          }),
        );
        if (pool) {
          const pos: PositionRecord = {
            positionId: onChainPos.positionPubKey,
            poolAddress: onChainPos.poolAddress,
            positionPubKey: onChainPos.positionPubKey,
            depositedUsd: 0,
            currentValueUsd: 0,
            tokenXSymbol: pool.tokenXSymbol,
            tokenYSymbol: pool.tokenYSymbol,
            activeBinId: pool.activeBinId,
            lowerBinId: onChainPos.lowerBinId,
            upperBinId: onChainPos.upperBinId,
            timestamp: Date.now(),
            outOfRangeSince: null,
            oorCycleCount: 0,
            lastFeeClaimAt: Date.now(),
            trailingStopThreshold: null,
            highestValueUsd: null,
            // Treat discovery as a fresh range anchor so vol-exit/rebalance
            // intervals do not treat lastRebalanceAt=0 as "ancient history".
            lastRebalanceAt: Date.now(),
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
          };
          trackedPositions.set(onChainPos.positionPubKey, pos);
          yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
          yield* memory
            .upsert({
              category: "warning",
              content: `External position ${onChainPos.positionPubKey} detected in ${onChainPos.poolAddress} and added to tracking.`,
              poolAddress: onChainPos.poolAddress,
            })
            .pipe(Effect.ignore);
        }
      }
    }

    return {
      succeeded: true,
      unresolvedPoolAddresses,
      adoptedPoolAddresses: [...adoptedPoolAddresses],
    };
  });
}

// ─── Build the dependency layer ──────────────────────────────────────────────

type AllServices =
  | ConfigService
  | AdapterService
  | DecisionService
  | StrategyService
  | MemoryService
  | RiskService
  | BlacklistService
  | AuditService
  | ScreenerService
  | DbService
  | RevenueConfigService
  | AgentService
  | AgentStateService
  | McpServerService
  | HttpStatusServerService
  | GeckoTerminalService
  | KrystalService
  | PythPriceService
  | AlertService
  | CopySignalService;

interface EconomicsGateResult {
  readonly blocked: boolean;
  readonly reason: string | null;
}

function evaluateEconomicsGate(
  mode: AppConfig["unitEconomicsGate"],
  verdict: EconomicsVerdict | null,
  riskApproved: boolean,
): EconomicsGateResult {
  if (mode !== "enforce" || verdict === null || !verdict.blocked || !riskApproved) {
    return { blocked: false, reason: null };
  }
  return { blocked: true, reason: `[unit-economics] ${verdict.reason}` };
}

function logWarnOnlyEconomics(
  mode: AppConfig["unitEconomicsGate"],
  pool: string,
  action: string,
  reason: string,
): void {
  if (mode !== "warn") return;
  logger.warn("Unit economics below hurdle (warn-only)", { pool, action, reason });
}

function parseJsonOr<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function withDefault<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}

function buildAgentLayer(cfg?: AppConfig) {
  if (cfg === undefined || !cfg.agentiveMode) return Layer.succeed(AgentService, AgentNoOp);
  return AgentLive(cfg);
}

function buildMcpLayer(
  cfg: AppConfig | undefined,
  state: ReturnType<typeof AgentStateMutable>["layer"],
) {
  if (cfg === undefined || !cfg.agentMcpEnabled) {
    return Layer.succeed(McpServerService, { start: () => Effect.void, stop: () => Effect.void });
  }
  return Layer.provide(McpServerLive(cfg), state);
}

function buildHttpLayer(
  cfg: AppConfig | undefined,
  state: ReturnType<typeof AgentStateMutable>["layer"],
) {
  if (cfg === undefined || cfg.agentHttpPort <= 0) {
    return Layer.succeed(HttpStatusServerService, {
      start: () => Effect.void,
      stop: () => Effect.void,
    });
  }
  return Layer.provide(HttpStatusServerLive(cfg), state);
}

export function buildLayer(
  cfg?: AppConfig,
): Layer.Layer<AllServices, ConfigError | Config.ConfigError, never> {
  const dbLayer = DbLive(cfg?.sqliteDbPath);
  const configLayer = ConfigLive;

  const adapter = Layer.provide(AdapterLive, configLayer);
  const memory = Layer.provide(MemoryLive, dbLayer);
  const audit = Layer.provide(AuditLive, dbLayer);
  // Available-but-unconsumed: PythPriceLive exposes USD prices through the
  // PythPriceService Tag; no decision/risk code reads it yet (follow-up).
  const pythPrice = Layer.provide(PythPriceLive, configLayer);

  const screenerDeps = Layer.merge(adapter, StrategyLive);
  const screener = Layer.provide(
    ScreenerLive({
      minTvlUsd: withDefault(cfg?.discoveryMinTvlUsd, 1_000_000),
      minFeeRatio: withDefault(cfg?.discoveryMinFeeRatio, 1.5),
      volumeAuthThreshold: withDefault(cfg?.volumeAuthThreshold, 0.7),
      minBinUtilization: withDefault(cfg?.minBinUtilization, 0.3),
    }),
    screenerDeps,
  );
  const risk = RiskLive({
    confidenceThreshold: withDefault(cfg?.confidenceThreshold, 0.65),
    maxRebalanceRangeBins: withDefault(cfg?.maxRebalanceRangeBins, 50),
    stopLossPct: withDefault(cfg?.stopLossPct, 0.15),
    maxPerPoolAllocationPct: withDefault(cfg?.maxPerPoolAllocationPct, 0.4),
    maxPositionsPerPool: withDefault(cfg?.maxPositionsPerPool, 2),
    maxObservedPriceRangePct: withDefault(cfg?.maxObservedPriceRangePct, 30),
  });
  const blacklist = BlacklistLive({
    deployerBlacklistPath: withDefault(
      cfg?.deployerBlacklistPath,
      "./engine/data/deployer-blacklist.json",
    ),
    tokenBlacklistPath: withDefault(cfg?.tokenBlacklistPath, "./engine/data/token-blacklist.json"),
  });

  const revenueConfigDeps = Layer.merge(dbLayer, configLayer);
  const revenueConfig = Layer.provide(RevenueConfigServiceLive, revenueConfigDeps);

  const merged = Layer.merge(adapter, StrategyLive);
  const merged2 = Layer.merge(merged, dbLayer);
  const merged3 = Layer.merge(merged2, memory);
  const merged4 = Layer.merge(merged3, risk);
  const merged5 = Layer.merge(merged4, blacklist);
  const merged6 = Layer.merge(merged5, audit);
  const merged7 = Layer.merge(merged6, screener);
  const merged8 = Layer.merge(merged7, configLayer);
  const merged11 = Layer.merge(merged8, DecisionLive);
  const merged11a = Layer.merge(merged11, revenueConfig);
  const merged11b = Layer.merge(merged11a, KrystalLive);
  const merged11c = Layer.merge(merged11b, GeckoTerminalLive);
  const merged11d = Layer.merge(merged11c, pythPrice);

  const agentLayer = buildAgentLayer(cfg);
  const agentStateLayer = AgentStateMutable({
    maxPendingProposals: withDefault(cfg?.agentProposalMaxQueueSize, 50),
  }).layer;
  const mcpLayer = buildMcpLayer(cfg, agentStateLayer);
  const httpLayer = buildHttpLayer(cfg, agentStateLayer);

  const merged12 = Layer.merge(merged11d, agentLayer);
  const merged13 = Layer.merge(merged12, agentStateLayer);
  const merged14 = Layer.merge(merged13, mcpLayer);
  const merged15 = Layer.merge(merged14, httpLayer);

  const alertDeps = Layer.merge(dbLayer, configLayer);
  const alertLayer = Layer.provide(AlertLive, alertDeps);
  const merged16 = Layer.merge(merged15, alertLayer);
  const copySignalLayer = Layer.provide(CopySignalLive, configLayer);
  const merged17 = Layer.merge(merged16, copySignalLayer);

  const out: Layer.Layer<AllServices, ConfigError | Config.ConfigError, never> = merged17;
  return out;
}

// ─── Paper execution ─────────────────────────────────────────────────────────

export interface ExecutePaperDeps {
  readonly db: DbApi;
  readonly trackedPositions: Map<string, PositionRecord>;
  readonly strategy: StrategyApi;
  readonly entryStrategyMode: EntryStrategyMode;
  readonly entryRangeHalfWidth?: number;
  readonly paperGasCostUsd?: number;
}

export interface ExecutePaperPool {
  readonly activeBinId: number;
  readonly binStep: number;
  readonly tokenXSymbol: string;
  readonly tokenYSymbol: string;
  readonly currentPrice: number;
}

function executePaperEnter(
  deps: ExecutePaperDeps,
  decision: AgentDecision,
  pool: ExecutePaperPool,
  positionSizeUsd: number,
  signalTimestamp?: number,
  signalSnapshotId?: number,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const { db, trackedPositions, strategy, entryStrategyMode, entryRangeHalfWidth } = deps;
    // Legacy parity: re-entering a pool whose live position was paper-exited
    // keeps the live identity so the rows merge instead of duplicating.
    const liveExited = positionsForPool(trackedPositions, decision.poolAddress).find(
      (p) => p.paperExitedAt !== null && p.positionPubKey !== null,
    );
    // Paper/live parity: the simulated range comes from the same
    // recommendBinRange live entries use, so paper validates real behavior.
    const recommended = strategy.recommendBinRange(
      pool.activeBinId,
      pool.binStep,
      entryRangeHalfWidth,
    );
    const positionId = liveExited
      ? liveExited.positionPubKey!
      : `paper-${decision.poolAddress}-${randomUUID()}`;
    const pos: PositionRecord = {
      positionId,
      poolAddress: decision.poolAddress,
      positionPubKey: liveExited ? liveExited.positionPubKey : null,
      depositedUsd: positionSizeUsd,
      currentValueUsd: positionSizeUsd,
      tokenXSymbol: pool.tokenXSymbol,
      tokenYSymbol: pool.tokenYSymbol,
      activeBinId: pool.activeBinId,
      lowerBinId: recommended.lowerBinId,
      upperBinId: recommended.upperBinId,
      timestamp: Date.now(),
      outOfRangeSince: null,
      oorCycleCount: 0,
      lastFeeClaimAt: Date.now(),
      trailingStopThreshold: null,
      highestValueUsd: null,
      // Anchor the rebalance/vol-exit clock at entry — lastRebalanceAt=0 made
      // timeSinceRebal ≈ epoch age and let vol-exit fire on the first noisy cycle.
      lastRebalanceAt: Date.now(),
      paperExitedAt: liveExited ? liveExited.paperExitedAt : null,
      entrySignalTimestamp: signalTimestamp ?? null,
      entrySignalSnapshotId: signalSnapshotId ?? null,
      entryPriceUsd: pool.currentPrice,
      entryAmountXUsd: positionSizeUsd / 2,
      entryAmountYUsd: positionSizeUsd / 2,
      cumulativeFeesClaimedUsd: 0,
      cumulativeRewardsClaimedUsd: 0,
      closedAt: null,
      realizedPnlUsd: null,
      positionMode: decision.positionMode ?? null,
      tpLadderJson: decision.tpLadderJson ?? null,
      invalidationStopPrice: decision.invalidationStopPrice ?? null,
    };
    trackedPositions.set(pos.positionId, pos);
    yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
    yield* db
      .savePositionEvent({
        id: randomUUID(),
        poolAddress: decision.poolAddress,
        positionPubKey: pos.positionPubKey,
        positionId: pos.positionId,
        event: "ENTER",
        valueUsd: positionSizeUsd,
        feesUsd: null,
        price: pool.currentPrice,
        metadata: {
          lowerBinId: pos.lowerBinId,
          upperBinId: pos.upperBinId,
          strategyMode: entryStrategyMode,
        },
        createdAt: Date.now(),
      })
      .pipe(Effect.ignore);
  });
}

function executePaperExit(
  deps: ExecutePaperDeps,
  decision: AgentDecision,
  pool: ExecutePaperPool,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never, never> {
  return Effect.gen(function* () {
    const { db, trackedPositions } = deps;
    const pos = resolveTargetPosition(trackedPositions, decision);
    // A dust-cleanup EXIT is exempt from the live-position guard: the
    // position is already worthless (an externally-closed residual), so
    // paper mode should clear it from tracking and free its slot even
    // though it still carries an on-chain pubkey. Otherwise a live position
    // must not be "exited" without a real on-chain close.
    const isDustCleanup = decision.reasoning.includes("[dust-cleanup]");
    if (pos?.positionPubKey && !isDustCleanup) {
      // Live position — paper trading must not "exit" it without an on-chain tx.
      // Skip and warn so the user can switch to live mode to actually close it.
      console.warn(
        `[PAPER] Skipping EXIT for ${pos.positionId} on ${decision.poolAddress} — this is a live position ` +
          `(pubKey: ${pos.positionPubKey}). Switch to live mode to close it on-chain.`,
      );
      return {
        executed: false,
        error: `Skipping EXIT for live position in paper mode: ${pos.positionId}`,
      };
    }
    if (pos) {
      // ponytail: L2 gas (enter+exit); 0.5 default covers Base/Robinhood (200k gas + L1 data)
      const gasCostUsd = (deps.paperGasCostUsd ?? 0.5) * 2;
      const realizedPnlUsd = computeNetRealizedPnlUsd({
        finalValueUsd: pos.currentValueUsd,
        cumulativeFeesClaimedUsd: pos.cumulativeFeesClaimedUsd,
        cumulativeRewardsClaimedUsd: pos.cumulativeRewardsClaimedUsd ?? 0,
        costBasisUsd: pos.depositedUsd,
        settlementCostUsd: 0,
        executionCostUsd: gasCostUsd,
      });
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: pos.positionPubKey,
          positionId: pos.positionId,
          event: "EXIT",
          valueUsd: pos.currentValueUsd,
          feesUsd: pos.cumulativeFeesClaimedUsd,
          price: pool.currentPrice,
          metadata: { realizedPnlUsd },
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
      yield* persist(
        `closePosition ${pos.positionId}`,
        db.closePosition(pos.positionId, realizedPnlUsd),
      );
      if (pos.entrySignalSnapshotId != null) {
        yield* db
          .recordSignalOutcome(pos.entrySignalSnapshotId, realizedPnlUsd)
          .pipe(Effect.ignore);
      }
      yield* persist(`markPaperExited ${pos.positionId}`, db.markPaperExited(pos.positionId));
      trackedPositions.delete(pos.positionId);
    }
    return { executed: true, error: undefined };
  });
}

function executePaperRebalance(
  deps: ExecutePaperDeps,
  decision: AgentDecision,
  pool: ExecutePaperPool,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const { db, trackedPositions } = deps;
    if (decision.rebalanceParams === undefined) return;
    const current = resolveTargetPosition(trackedPositions, decision);
    if (current) {
      const updated: PositionRecord = {
        ...current,
        lowerBinId: decision.rebalanceParams.newLowerBinId,
        upperBinId: decision.rebalanceParams.newUpperBinId,
        lastRebalanceAt: Date.now(),
      };
      trackedPositions.set(updated.positionId, updated);
      yield* persist(`savePosition ${updated.positionId}`, db.savePosition(updated));
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: updated.positionPubKey,
          positionId: updated.positionId,
          event: "REBALANCE",
          valueUsd: updated.currentValueUsd,
          feesUsd: null,
          price: pool.currentPrice,
          metadata: {
            newLowerBinId: decision.rebalanceParams.newLowerBinId,
            newUpperBinId: decision.rebalanceParams.newUpperBinId,
          },
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
    }
  });
}

export function executePaper(
  deps: {
    db: DbApi;
    trackedPositions: Map<string, PositionRecord>;
    strategy: StrategyApi;
    entryStrategyMode: EntryStrategyMode;
    entryRangeHalfWidth?: number;
    paperGasCostUsd?: number;
  },
  decision: AgentDecision,
  pool: {
    activeBinId: number;
    binStep: number;
    tokenXSymbol: string;
    tokenYSymbol: string;
    currentPrice: number;
  },
  signalTimestamp?: number,
  signalSnapshotId?: number,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never> {
  return Effect.gen(function* () {
    if (decision.action === "ENTER" && decision.positionSizeUsd) {
      yield* executePaperEnter(
        deps,
        decision,
        pool,
        decision.positionSizeUsd,
        signalTimestamp,
        signalSnapshotId,
      );
    } else if (decision.action === "EXIT") {
      return yield* executePaperExit(deps, decision, pool);
    } else if (decision.action === "REBALANCE" && decision.rebalanceParams) {
      yield* executePaperRebalance(deps, decision, pool);
    }
    return { executed: true, error: undefined };
  });
}

/**
 * Paper-mode swap dry-run. Paper trades never broadcast, so the swap/unwrap
 * calldata path (buildV3ExactInputSingleCalldataV2 + unwrapWETH9 multicall via
 * prepareSwap, and the eth_call simulation via simulateSwap) is otherwise never
 * exercised by an ENTER when the engine runs in paper mode. This runs the REAL
 * quote → prepare → simulate sequence against one non-native leg of the pool
 * and logs the outcome, so the tx-layer swap fix is validated without real
 * funds. Non-blocking: any failure (missing adapter methods, no wallet, an
 * unpriceable leg, or a simulation revert) is caught and only logged — it never
 * fails the paper ENTER.
 */
const paperSwapDryRun = (
  adapter: AdapterApi,
  decision: AgentDecision,
  pool: PoolState,
): Effect.Effect<void, never> =>
  Effect.gen(function* () {
    if (decision.action !== "ENTER" || !decision.positionSizeUsd) return;
    if (!adapter.quoteSwap || !adapter.prepareSwap || !adapter.simulateSwap) {
      console.info("[PAPER][swap-dry-run] swap path not available on adapter — skipping");
      return;
    }
    const probe = paperSwapProbeInput(pool, decision.positionSizeUsd);
    if (probe === null) {
      console.info("[PAPER][swap-dry-run] leg unpriceable at dry-run size — skipping");
      return;
    }
    const { leg, amountAtomic } = probe;
    // Timeout-guard the dry-run so a hanging RPC never stalls the paper loop.
    const result = yield* Effect.result(
      Effect.timeout(
        Effect.gen(function* () {
          const quote = yield* adapter.quoteSwap!({
            inputMint: leg,
            outputMint: NATIVE_MINT,
            amountAtomic,
            slippageBps: 100,
          });
          const prepared = yield* adapter.prepareSwap!(quote);
          const sim = yield* adapter.simulateSwap!(prepared);
          return {
            ok: true,
            leg,
            amountAtomic,
            outAtomic: quote.outAmountAtomic,
            minOut: quote.minimumOutAmountAtomic,
            calldataBytes: prepared.transactionBase64.length,
            simulated: sim.successful,
          };
        }),
        "5 seconds",
      ),
    );
    if (result._tag !== "Success") {
      console.info(
        `[PAPER][swap-dry-run] ${leg.slice(0, 8)} → ETH dry-run failed: ${String(result.failure)}`,
      );
      return;
    }
    const d = result.success;
    console.info(
      `[PAPER][swap-dry-run] ${leg.slice(0, 8)} → ETH ${d.amountAtomic.toString()} in, ` +
        `${d.outAtomic.toString()} out (min ${d.minOut.toString()}), calldata ${d.calldataBytes}B, ` +
        `simulated ${d.simulated ? "OK" : "FAIL"}`,
    );
  });

/** Build the real-size token leg used by paper quote/prepare/simulate probes. */
export function paperSwapProbeInput(
  pool: PoolState,
  positionSizeUsd: number,
): { readonly leg: string; readonly amountAtomic: bigint } | null {
  const isNativeLike = (mint: string) =>
    mint === NATIVE_MINT ||
    mint.toLowerCase() === WETH9.toLowerCase() ||
    mint.toLowerCase() === STABLECOIN_MINT.toLowerCase();
  const leg = !isNativeLike(pool.tokenX)
    ? pool.tokenX
    : !isNativeLike(pool.tokenY)
      ? pool.tokenY
      : pool.tokenX;
  const isTokenX = leg.toLowerCase() === pool.tokenX.toLowerCase();
  const decimals = isTokenX ? pool.tokenXDecimals : pool.tokenYDecimals;
  const priceUsd = isTokenX ? pool.tokenXPriceUsd : pool.tokenYPriceUsd;
  if (
    decimals === undefined ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 36 ||
    priceUsd === undefined ||
    !Number.isFinite(priceUsd) ||
    priceUsd <= 0
  ) {
    return null;
  }
  const amountAtomic = usdToAtomic(Math.max(positionSizeUsd, 1), priceUsd, decimals);
  return amountAtomic > 0n ? { leg, amountAtomic } : null;
}

// ─── Live execution ──────────────────────────────────────────────────────────

interface AutonomousExecutionContext {
  readonly mode: Exclude<AutonomousTokenMode, "off">;
  readonly walletAddress: string;
  readonly agentInstanceId: string;
  readonly settlementMaxPendingMs: number;
  readonly settlementDustUsd: number;
}

function operationRecord(input: {
  readonly context: AutonomousExecutionContext;
  readonly id: string;
  readonly candidateId: string | null;
  readonly positionId: string | null;
  readonly poolAddress: string;
  readonly tokenMint: string;
  readonly operationType: ExecutionOperationRecord["operationType"];
  readonly status: ExecutionOperationRecord["status"];
  readonly amountAtomic: string | null;
  readonly txSignature: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}): ExecutionOperationRecord {
  return {
    id: input.id,
    walletAddress: input.context.walletAddress,
    agentInstanceId: input.context.agentInstanceId,
    candidateId: input.candidateId,
    positionId: input.positionId,
    poolAddress: input.poolAddress,
    tokenMint: input.tokenMint,
    operationType: input.operationType,
    status: input.status,
    amountAtomic: input.amountAtomic,
    txSignature: input.txSignature,
    error: input.error,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  };
}

/**
 * A planned operation is an intent, not proof that a transaction is in flight.
 * If the process dies after persisting that intent, the next process must close
 * it before status/health reports it as pending forever. The engine lock makes
 * this startup boundary safe: rows created before this process started cannot
 * belong to the current executor.
 */
export function recoverStaleExecutionOperations(
  db: Pick<DbApi, "listExecutionOperations" | "saveExecutionOperation">,
  context: Pick<AutonomousExecutionContext, "walletAddress" | "agentInstanceId">,
  processStartedAt: number,
): Effect.Effect<number, never> {
  return Effect.gen(function* () {
    const operations = yield* db
      .listExecutionOperations(context.walletAddress, context.agentInstanceId)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ExecutionOperationRecord>));
    let recovered = 0;
    for (const operation of operations) {
      if (operation.status !== "planned" || operation.createdAt >= processStartedAt) continue;
      yield* db
        .saveExecutionOperation({
          ...operation,
          status: "failed",
          error: "abandoned planned operation from a previous process",
          updatedAt: processStartedAt,
        })
        .pipe(Effect.ignore);
      recovered += 1;
    }
    return recovered;
  });
}

/**
 * Execute a live decision. Entry token preparation is part of the live-tx
 * milestone (the EVM adapter rejects live ENTERs today); callers
 * must still provide it because the function signature does not conditionally
 * expose the dependency.
 */
export interface ExecuteLiveDeps {
  readonly adapter: AdapterApi;
  readonly strategy: StrategyApi;
  readonly db: DbApi;
  readonly revenueConfigSvc: RevenueConfigApi;
  readonly trackedPositions: Map<string, PositionRecord>;
  readonly nativePriceUsd: number;
  readonly entryStrategyMode: EntryStrategyMode;
  readonly entryRangeHalfWidth?: number;
  readonly minNativeForEntryWei?: bigint | undefined;
  readonly minNativeForGasWei?: bigint | undefined;
  readonly gasReservePct?: number | undefined;
  readonly entryMinRangePct?: number | undefined;
  readonly reconcileRequestedPools?: Set<string>;
  readonly memory?: MemoryApi;
  readonly unpricedExitWarnedPools?: Set<string>;
  readonly autonomous?: AutonomousExecutionContext;
  readonly candidateId?: string;
}

export interface ExecuteLivePool {
  readonly activeBinId: number;
  readonly binStep: number;
  readonly tokenXSymbol: string;
  readonly tokenYSymbol: string;
  readonly tokenX?: string;
  readonly tokenY?: string;
  readonly currentPrice: number;
}

function updateExecutionOperation(
  db: DbApi,
  operation: ExecutionOperationRecord,
  update: Pick<ExecutionOperationRecord, "status" | "error" | "txSignature">,
): Effect.Effect<void, never, never> {
  return db
    .saveExecutionOperation({
      ...operation,
      ...update,
      updatedAt: Date.now(),
    })
    .pipe(Effect.ignore);
}

function failPlannedEntryOp(
  db: DbApi,
  operation: ExecutionOperationRecord,
  error: string,
): Effect.Effect<void, never, never> {
  return db
    .saveExecutionOperation({
      ...operation,
      status: "failed",
      error,
      updatedAt: Date.now(),
    })
    .pipe(Effect.ignore);
}

function planLiveEntryOperation(
  autonomous: AutonomousExecutionContext | undefined,
  db: DbApi,
  decision: AgentDecision,
  pool: ExecuteLivePool,
): Effect.Effect<{ error: string } | { operation: ExecutionOperationRecord | null }, never, never> {
  return Effect.gen(function* () {
    if (!(decision.action === "ENTER" && decision.positionSizeUsd && autonomous && pool.tokenX)) {
      return { operation: null };
    }
    const now = Date.now();
    const entryOperation = operationRecord({
      context: autonomous,
      id: randomUUID(),
      candidateId: null,
      positionId: null,
      poolAddress: decision.poolAddress,
      tokenMint: pool.tokenX,
      operationType: "entry",
      status: "planned",
      amountAtomic: null,
      txSignature: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
    const persisted = yield* db.saveExecutionOperation(entryOperation).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!persisted) {
      return { error: "Unable to persist entry operation before execution" };
    }
    return { operation: entryOperation };
  });
}

function topUpNativeForEntry(
  adapter: AdapterApi,
  minNativeForEntryWei: bigint | undefined,
  nativePriceUsd: number,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    // Align the automatic top-up with the live-entry SOL reserve, but size the
    // swap to the ACTUAL DEFICIT (plus a slippage/fee buffer), not the full
    // reserve: swapping the whole reserve when the wallet is only slightly
    // below it wastes USDC that token preparation downstream still needs, and
    // can fail an otherwise fundable ENTER. NATIVE_GAS_TOP_UP_THRESHOLD_WEI
    // aliases the reserve, so the swap trigger and the entry gate share one
    // value. When the balance read fails (null), skip the top-up entirely —
    // the post-swap recheck below will independently reject the ENTER if the
    // SOL balance cannot be confirmed.
    // Top-up in WEI end-to-end (safety audit: the old lamports-scaled
    // numbers made the trigger threshold 1e9x too small — the top-up never
    // fired — and the swap size 1e9x too large — it drained the whole
    // stablecoin leg).
    const entryReserveWei = minNativeForEntryWei ?? NATIVE_GAS_TOP_UP_THRESHOLD_WEI;
    const preSwapNativeWei = yield* adapter
      .getNativeBalance()
      .pipe(Effect.orElseSucceed(() => null));
    if (preSwapNativeWei !== null && preSwapNativeWei < entryReserveWei) {
      const deficitWei = entryReserveWei - preSwapNativeWei;
      // Prefer a live NATIVE price from the adapter's price chain over the static
      // config fallback: when the market price exceeds nativePriceUsd (default
      // $150) by more than the 20% buffer, the static value underfunds the
      // swap and the post-swap balance check rejects an otherwise-fundable
      // ENTER. A failed price lookup falls back to the config value.
      const liveNativePrice = yield* adapter
        .getTokenPrices([NATIVE_MINT], { useFallback: false })
        .pipe(
          Effect.map((prices) => prices[NATIVE_MINT]),
          Effect.orElseSucceed(() => undefined),
        );
      const effectiveNativePrice =
        typeof liveNativePrice === "number" && liveNativePrice > 0
          ? liveNativePrice
          : nativePriceUsd;
      const deficitEth = Number(deficitWei) / 1e18;
      const topUpUsdc =
        effectiveNativePrice > 0
          ? Math.max(GAS_TOP_UP_STABLECOIN, Math.ceil(deficitEth * effectiveNativePrice * 1.2))
          : GAS_TOP_UP_STABLECOIN;
      yield* adapter.swapUSDCForNative(entryReserveWei, topUpUsdc).pipe(Effect.ignore);
    }
  });
}

function readNativeBalanceGate(
  adapter: AdapterApi,
  db: DbApi,
  autonomous: AutonomousExecutionContext | undefined,
  entryOperation: ExecutionOperationRecord | null,
  minNativeForEntryWei: bigint | undefined,
  minNativeForGasWei: bigint | undefined,
  gasReservePct: number | undefined,
): Effect.Effect<{ ok: true; wei: bigint } | { ok: false; error: string }, never, never> {
  return Effect.gen(function* () {
    const nativeBalance = yield* adapter.getNativeBalance().pipe(
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      Effect.map((lamports) => ({ value: lamports, error: undefined as string | undefined })),
      Effect.catch((err) =>
        Effect.succeed({
          value: null,
          error: `Unable to read native ETH balance: ${err instanceof Error ? err.message : String(err)}`,
        }),
      ),
    );
    // A planned entry operation is abandoned here — the ENTER is rejected by
    // the SOL gate before any on-chain action. Close it out (failed) so the
    // execution_operations ledger does not retain a dangling 'planned' row.
    if (nativeBalance.value === null) {
      const error = nativeBalance.error ?? "Unable to read native ETH balance";
      if (autonomous && entryOperation) {
        yield* failPlannedEntryOp(db, entryOperation, error);
      }
      return { ok: false as const, error };
    }
    const nativeBalanceWei = nativeBalance.value;
    const minEntryWei = minNativeForEntryWei ?? MIN_NATIVE_FOR_ENTRY_WEI;
    const minGasWei = minNativeForGasWei ?? MIN_NATIVE_FOR_GAS_WEI;
    // Fee-Truth gas reserve (rule 6): spendable = balance - max(10% of
    // balance, emergency-exit minimum). The ENTER must fit INSIDE the
    // spendable budget — the reserve is untouchable for LP deployment.
    const entryBudget = entryBudgetWei(nativeBalanceWei, {
      reservePct: Math.round((gasReservePct ?? 0.1) * 100),
      emergencyExitWei: minGasWei,
    });
    if (entryBudget < minEntryWei) {
      const spendableHuman = (Number(entryBudget) / 1e18).toFixed(6);
      const neededHuman = (Number(minEntryWei) / 1e18).toFixed(6);
      const balanceHuman = (Number(nativeBalanceWei) / 1e18).toFixed(6);
      const reserveHuman = (Number(nativeBalanceWei - entryBudget) / 1e18).toFixed(6);
      console.warn(
        `Insufficient ETH for ENTER — spendable ${spendableHuman} ETH (of ${balanceHuman}), need ${neededHuman} ETH ` +
          `(reserve ${reserveHuman} held for gas/exit)`,
      );
      const error =
        `Insufficient ETH for ENTER — spendable: ${spendableHuman} ETH, ` +
        `needed: ${neededHuman} ETH, ` +
        `reserve: ${reserveHuman} ETH`;
      if (autonomous && entryOperation) {
        yield* failPlannedEntryOp(db, entryOperation, error);
      }
      return { ok: false as const, error };
    }
    return { ok: true as const, wei: nativeBalanceWei };
  });
}

type LiveEnterRangePlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly floored: { readonly lowerBinId: number; readonly upperBinId: number };
    };

function resolveLiveEnterRange(
  strategy: StrategyApi,
  pool: ExecuteLivePool,
  entryRangeHalfWidth: number | undefined,
  entryMinRangePct: number | undefined,
): LiveEnterRangePlan {
  const recommended = strategy.recommendBinRange(
    pool.activeBinId,
    pool.binStep,
    entryRangeHalfWidth,
  );
  // A pool trading at the tick-domain edge with a wide volatility range
  // clamps to a degenerate range (lower >= upper) — entering it is
  // impossible; fail cleanly instead of letting the SDK invariant crash.
  if (recommended.lowerBinId >= recommended.upperBinId) {
    return {
      ok: false,
      error: `ENTER skipped: pool at tick-domain edge — range ${recommended.lowerBinId}-${recommended.upperBinId} is degenerate`,
    };
  }
  // Fee-Truth range floor: the minted range must span at least
  // ENTRY_MIN_RANGE_PCT (default 20%) around the current price.
  const floored = floorRangeToMinPct(
    pool.activeBinId,
    pool.binStep,
    recommended.lowerBinId,
    recommended.upperBinId,
    entryMinRangePct ?? 0.2,
  );
  return { ok: true, floored };
}

function failLiveEnterOperation(
  db: DbApi,
  entryOperation: ExecutionOperationRecord | null | undefined,
  error: string,
): Effect.Effect<void, never, never> {
  if (!entryOperation) return Effect.void;
  return updateExecutionOperation(db, entryOperation, {
    status: "failed",
    error,
    txSignature: null,
  });
}

type LiveEnterResult = Effect.Success<ReturnType<AdapterApi["enterPosition"]>>;

function buildLiveEnterPosition(
  decision: AgentDecision,
  pool: ExecuteLivePool,
  minted: LiveEnterResult,
  floored: { readonly lowerBinId: number; readonly upperBinId: number },
  signalTimestamp: number | undefined,
  signalSnapshotId: number | undefined,
): PositionRecord {
  return {
    positionId: minted.positionPubKey,
    poolAddress: decision.poolAddress,
    positionPubKey: minted.positionPubKey,
    // Basis = ACTUAL deployed legs, not the USD target: v3 pool math
    // pulls both legs from the liquidity, so a $10.12 target can
    // deploy ~$5 (the pool's computed amounts, capped by the desired
    // min leg). Comparing the target against the deployed value read a
    // phantom ~50% loss and tripped the stop-loss on a healthy
    // position (WETH/LEMON, 2026-08-14).
    depositedUsd: minted.amountXUsd + minted.amountYUsd,
    currentValueUsd: minted.amountXUsd + minted.amountYUsd,
    tokenXSymbol: pool.tokenXSymbol,
    tokenYSymbol: pool.tokenYSymbol,
    activeBinId: pool.activeBinId,
    lowerBinId: minted.lowerBinId ?? floored.lowerBinId,
    upperBinId: minted.upperBinId ?? floored.upperBinId,
    timestamp: Date.now(),
    outOfRangeSince: null,
    oorCycleCount: 0,
    lastFeeClaimAt: Date.now(),
    trailingStopThreshold: null,
    highestValueUsd: null,
    // Anchor the rebalance/vol-exit clock at entry — lastRebalanceAt=0 made
    // timeSinceRebal ≈ epoch age and let vol-exit fire on the first noisy cycle.
    lastRebalanceAt: Date.now(),
    paperExitedAt: null,
    entrySignalTimestamp: signalTimestamp ?? null,
    entrySignalSnapshotId: signalSnapshotId ?? null,
    entryPriceUsd: pool.currentPrice,
    // Entry legs come from the adapter's executed deposit: 50/50 for a
    // two-sided entry, full-size/0 for a single-sided one.
    entryAmountXUsd: minted.amountXUsd,
    entryAmountYUsd: minted.amountYUsd,
    cumulativeFeesClaimedUsd: 0,
    cumulativeRewardsClaimedUsd: 0,
    closedAt: null,
    realizedPnlUsd: null,
    positionMode: decision.positionMode ?? null,
    tpLadderJson: decision.tpLadderJson ?? null,
    invalidationStopPrice: decision.invalidationStopPrice ?? null,
  };
}

function persistLiveEnterSuccess(
  db: DbApi,
  trackedPositions: Map<string, PositionRecord>,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  pos: PositionRecord,
  minted: LiveEnterResult,
  positionSizeUsd: number,
  entryStrategyMode: EntryStrategyMode,
  entryOperation: ExecutionOperationRecord | null | undefined,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    trackedPositions.set(pos.positionId, pos);
    yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
    yield* db
      .savePositionEvent({
        id: randomUUID(),
        poolAddress: decision.poolAddress,
        positionPubKey: pos.positionPubKey,
        positionId: pos.positionId,
        event: "ENTER",
        valueUsd: positionSizeUsd,
        feesUsd: null,
        price: pool.currentPrice,
        metadata: {
          lowerBinId: pos.lowerBinId,
          upperBinId: pos.upperBinId,
          txSignature: minted.txSignature,
          depositMode: minted.depositMode,
          strategyMode: entryStrategyMode,
        },
        createdAt: Date.now(),
      })
      .pipe(Effect.ignore);
    if (entryOperation) {
      yield* db
        .saveExecutionOperation({
          ...entryOperation,
          positionId: pos.positionId,
          status: "confirmed",
          txSignature: minted.txSignature,
          updatedAt: Date.now(),
        })
        .pipe(Effect.ignore);
    }
  });
}

function executeLiveEnterMint(
  deps: ExecuteLiveDeps,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  positionSizeUsd: number | undefined,
  signalTimestamp?: number,
  signalSnapshotId?: number,
  entryOperation?: ExecutionOperationRecord | null,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never, never> {
  const { adapter, strategy, db, trackedPositions, entryStrategyMode, entryRangeHalfWidth } = deps;
  return Effect.gen(function* () {
    if (positionSizeUsd === undefined) {
      const error = "ENTER decision missing position size";
      yield* failLiveEnterOperation(db, entryOperation, error);
      return { executed: false, error };
    }
    const plan = resolveLiveEnterRange(strategy, pool, entryRangeHalfWidth, deps.entryMinRangePct);
    if (!plan.ok) {
      yield* failLiveEnterOperation(db, entryOperation, plan.error);
      return {
        executed: false,
        error: plan.error,
      };
    }
    const floored = plan.floored;
    const enterResult = yield* adapter
      .enterPosition(
        decision.poolAddress,
        floored.lowerBinId,
        floored.upperBinId,
        positionSizeUsd,
        { strategyMode: entryStrategyMode },
      )
      .pipe(
        Effect.tap((r) =>
          Effect.sync(() =>
            console.info("Live position entered", {
              pool: decision.poolAddress,
              position: r.positionPubKey,
              tx: r.txSignature,
            }),
          ),
        ),
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        Effect.map((r) => ({ result: r, error: undefined as string | undefined })),
        Effect.catch((err) => {
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          const msg = (err as { message?: string }).message ?? String(err);
          console.error("Live ENTER failed", {
            pool: decision.poolAddress,
            err: msg,
          });
          return Effect.succeed({ result: null, error: msg });
        }),
      );
    if (enterResult.result) {
      const pos = buildLiveEnterPosition(
        decision,
        pool,
        enterResult.result,
        floored,
        signalTimestamp,
        signalSnapshotId,
      );
      yield* persistLiveEnterSuccess(
        db,
        trackedPositions,
        decision,
        pool,
        pos,
        enterResult.result,
        positionSizeUsd,
        entryStrategyMode,
        entryOperation,
      );
      return { executed: true, error: undefined };
    }
    yield* failLiveEnterOperation(
      db,
      entryOperation,
      enterResult.error ?? "ENTER execution failed",
    );
    return { executed: false, error: enterResult.error };
  });
}

function planLiveExitOperation(
  decision: AgentDecision,
  pool: ExecuteLivePool,
  pos: PositionRecord | undefined,
  autonomous: AutonomousExecutionContext | undefined,
  candidateId: string | undefined,
  db: DbApi,
): Effect.Effect<{ error: string } | { operation: ExecutionOperationRecord | null }, never, never> {
  return Effect.gen(function* () {
    if (!(autonomous && pos && pool.tokenX)) {
      return { operation: null };
    }
    const now = Date.now();
    const exitOperation = operationRecord({
      context: autonomous,
      id: randomUUID(),
      candidateId: candidateId ?? null,
      positionId: pos.positionId,
      poolAddress: decision.poolAddress,
      tokenMint: pool.tokenX ?? null,
      operationType: "exit",
      status: "planned",
      amountAtomic: null,
      txSignature: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
    const persisted = yield* db.saveExecutionOperation(exitOperation).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!persisted) {
      return { error: "Unable to persist exit operation before execution" };
    }
    return { operation: exitOperation };
  });
}

type LiveExitAttempt = {
  readonly exited: boolean;
  readonly exitError: string | undefined;
  readonly exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null;
  readonly exitOperation: ExecutionOperationRecord | null;
};

function probeMinedExit(
  adapter: AdapterApi,
  poolAddress: string,
  positionPubKey: string,
): Effect.Effect<Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null, never, never> {
  return Effect.gen(function* () {
    // A receipt-wait timeout can fire AFTER the tx mined: the EXIT
    // actually landed but the adapter gave up waiting. Probe the chain —
    // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
    // if the position is gone, treat the exit as executed so the close
    // bookkeeping books its PnL (unresolved amounts -> NULL realized
    // PnL, honest) instead of reconcile silently deleting the row and
    // losing the trade from the ledger + leaving peak equity stale.
    const walletAddress = adapter.getWalletAddress();
    if (walletAddress === null) return null;
    const livePositions = yield* adapter
      .getAllWalletPositions(walletAddress)
      .pipe(Effect.orElseSucceed(() => []));
    const stillOpen = livePositions.some((p) => p.positionPubKey === positionPubKey);
    if (stillOpen) return null;
    // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
    logger.info("EXIT mined despite receipt-wait timeout; booked as exited", {
      pool: poolAddress,
    });
    return {
      txSignature: "",
      withdrawnXAtomic: "0",
      withdrawnYAtomic: "0",
      withdrawnUsd: null,
      pendingFeeUsd: null,
      sweptRewards: [],
    };
  });
}

function runLiveExitAttempt(
  adapter: AdapterApi,
  db: DbApi,
  decision: AgentDecision,
  pos: PositionRecord | undefined,
  exitOperation: ExecutionOperationRecord | null,
  minNativeForGasWei: bigint | undefined,
  reconcileRequestedPools: Set<string> | undefined,
): Effect.Effect<LiveExitAttempt, never, never> {
  return Effect.gen(function* () {
    let exited = false;
    let exitError: string | undefined = undefined;
    let exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null = null;
    let operation = exitOperation;
    if (pos?.positionPubKey) {
      // Gas gate BEFORE EXIT (safety audit): a small wallet whose native
      // balance dropped below exit cost fails every EXIT forever — the
      // position stays open unmanaged. Surface a clear error (and the ENTER
      // path's top-up is ENTER-only, so the operator must top up).
      const exitGasFloorWei = minNativeForGasWei ?? MIN_NATIVE_FOR_GAS_WEI;
      const nativeBeforeExit = yield* adapter
        .getNativeBalance()
        .pipe(Effect.orElseSucceed(() => null));
      if (nativeBeforeExit !== null && nativeBeforeExit < exitGasFloorWei) {
        logger.warn("Live EXIT blocked: native balance below exit gas floor", {
          pool: decision.poolAddress,
          nativeWei: nativeBeforeExit.toString(),
          floorWei: exitGasFloorWei.toString(),
        });
        const error = `Insufficient native for EXIT gas (need >= ${exitGasFloorWei} wei; have ${nativeBeforeExit.toString()})`;
        if (operation) {
          yield* updateExecutionOperation(db, operation, {
            status: "failed",
            error,
            txSignature: null,
          });
        }
        return { exited, exitError: error, exitResultData, exitOperation: operation };
      }
      const exitResult = yield* adapter.exitPosition(decision.poolAddress, pos.positionPubKey).pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            console.info("Live position exited", {
              pool: decision.poolAddress,
              position: pos.positionPubKey,
            }),
          ),
        ),
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        Effect.map((r) => ({ result: r, error: undefined as string | undefined })),
        Effect.catch((err) => {
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          const msg = (err as { message?: string }).message ?? String(err);
          console.error("Live EXIT failed", {
            pool: decision.poolAddress,
            err: msg,
          });
          return Effect.succeed({ result: null, error: msg });
        }),
      );
      exited = exitResult.result !== null;
      exitError = exitResult.error;
      exitResultData = exitResult.result;
      if (operation && exitResult.result) {
        operation = {
          ...operation,
          status: "confirmed",
          txSignature: exitResult.result.txSignature,
          updatedAt: Date.now(),
        };
        yield* db.saveExecutionOperation(operation).pipe(Effect.ignore);
      }
      if (!exited) {
        // A receipt-wait timeout can fire AFTER the tx mined: the EXIT
        // actually landed but the adapter gave up waiting. Probe the chain —
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        // if the position is gone, treat the exit as executed so the close
        // bookkeeping books its PnL (unresolved amounts -> NULL realized
        // PnL, honest) instead of reconcile silently deleting the row and
        // losing the trade from the ledger + leaving peak equity stale.
        const minedData = yield* probeMinedExit(adapter, decision.poolAddress, pos.positionPubKey);
        if (minedData) {
          exited = true;
          exitResultData = minedData;
        }
        if (!exited) {
          // A failed close may have left the position half-closed on-chain
          // (the $27 phantom-row candidate: wallet holds withdrawn funds while
          // the row still counts in Σpositions). Flag the pool so the next
          // cycle's reconcile re-reads the wallet's real positions and drops
          // the row if it is gone — mirroring the atomic-rebalance failure path.
          reconcileRequestedPools?.add(decision.poolAddress);
        }
      }
    } else {
      exited = true;
    }
    return { exited, exitError, exitResultData, exitOperation: operation };
  });
}

function syncExitOperationState(
  db: DbApi,
  exitOperation: ExecutionOperationRecord | null,
  exited: boolean,
  exitError: string | undefined,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    if (exitOperation?.status !== "planned") return;
    if (exited) {
      yield* updateExecutionOperation(db, exitOperation, {
        status: "confirmed",
        error: null,
        txSignature: exitResultData?.txSignature ?? "",
      });
    } else {
      yield* updateExecutionOperation(db, exitOperation, {
        status: "failed",
        error: exitError ?? "EXIT execution failed",
        txSignature: null,
      });
    }
  });
}

function recordExitSettlements(
  db: DbApi,
  autonomous: AutonomousExecutionContext,
  pos: PositionRecord,
  decision: AgentDecision,
  tokenX: string,
  tokenY: string,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>>,
): Effect.Effect<
  { fatal: string } | { ok: true; now: number; attributableCount: number },
  never,
  never
> {
  return Effect.gen(function* () {
    const now = Date.now();
    const attributable = [
      {
        mint: tokenX,
        amountAtomic: exitResultData.withdrawnXAtomic ?? "0",
      },
      {
        mint: tokenY,
        amountAtomic: exitResultData.withdrawnYAtomic ?? "0",
      },
      ...(exitResultData.sweptRewards ?? [])
        .filter((reward) => reward.mint !== "unknown")
        .map((reward) => ({
          mint: reward.mint,
          amountAtomic: reward.amountAtomic,
        })),
    ].filter(({ amountAtomic }) => {
      try {
        return BigInt(amountAtomic) > 0n;
      } catch {
        return false;
      }
    });
    let settlementPersisted = true;
    for (const item of attributable) {
      const job: SettlementJobRecord = {
        id: randomUUID(),
        walletAddress: autonomous.walletAddress,
        agentInstanceId: autonomous.agentInstanceId,
        positionId: pos.positionId,
        poolAddress: decision.poolAddress,
        tokenMint: item.mint,
        amountAtomic: String(item.amountAtomic),
        destinationAsset: "ETH",
        status: "pending",
        attempts: 0,
        nextRetryAt: now,
        txSignature: null,
        confirmedOutputAtomic: null,
        outputUsd: null,
        executionCostUsd: null,
        finalizedAt: null,
        realizedPnlUsd: null,
        expiresAt: now + autonomous.settlementMaxPendingMs,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      yield* db.saveSettlementJob(job).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            settlementPersisted = false;
          }),
        ),
      );
      if (!settlementPersisted) {
        yield* db
          .saveSafetyPause({
            walletAddress: autonomous.walletAddress,
            agentInstanceId: autonomous.agentInstanceId,
            reason: "settlement_persistence_failed",
            triggeredAt: now,
            resolvedAt: null,
          })
          .pipe(Effect.ignore);
        break;
      }
    }
    if (!settlementPersisted) {
      return {
        fatal: "Unable to persist all exit settlement jobs; reconciliation required",
      };
    }
    return { ok: true as const, now, attributableCount: attributable.length };
  });
}

function recordExitSweepEvents(
  db: DbApi,
  pos: PositionRecord,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>>,
  now: number,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const pendingFeeUsd = exitResultData.pendingFeeUsd;
    if (typeof pendingFeeUsd === "number") {
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: pos.positionPubKey,
          positionId: pos.positionId,
          event: "CLAIM",
          valueUsd: null,
          feesUsd: pendingFeeUsd,
          price: pool.currentPrice,
          metadata: { kind: "exit_sweep" },
          createdAt: now,
        })
        .pipe(Effect.ignore);
    }
    if ((exitResultData.sweptRewards ?? []).length > 0) {
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: pos.positionPubKey,
          positionId: pos.positionId,
          event: "CLAIM",
          valueUsd:
            (exitResultData.sweptRewards ?? []).reduce(
              (sum, reward) => sum + (reward.amountUsd ?? 0),
              0,
            ) || null,
          feesUsd: null,
          price: pool.currentPrice,
          metadata: { kind: "exit_sweep_reward" },
          createdAt: now,
        })
        .pipe(Effect.ignore);
    }
  });
}

function closeExitedPosition(
  db: DbApi,
  trackedPositions: Map<string, PositionRecord>,
  pos: PositionRecord,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>>,
  attributableCount: number,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const withdrawnUsd = exitResultData.withdrawnUsd ?? null;
    const pricingUnresolved = withdrawnUsd === null;
    const realizedPnlUsd =
      pricingUnresolved || attributableCount > 0
        ? null
        : computeRealizedPnlUsd(
            withdrawnUsd,
            pos.cumulativeFeesClaimedUsd,
            pos.depositedUsd,
            pos.cumulativeRewardsClaimedUsd,
          );
    yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
    yield* persist(
      `closePosition ${pos.positionId}`,
      db.closePosition(pos.positionId, realizedPnlUsd),
    );
    trackedPositions.delete(pos.positionId);
    yield* db
      .savePositionEvent({
        id: randomUUID(),
        poolAddress: decision.poolAddress,
        positionPubKey: pos.positionPubKey,
        positionId: pos.positionId,
        event: "EXIT",
        valueUsd: exitResultData.withdrawnUsd ?? null,
        feesUsd: pos.cumulativeFeesClaimedUsd,
        price: pool.currentPrice,
        metadata: {
          settlementPending: attributableCount,
          txSignature: exitResultData.txSignature,
        },
        createdAt: Date.now(),
      })
      .pipe(Effect.ignore);
  });
}

function creditSweptRewards(
  db: DbApi,
  pos: PositionRecord,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  sweptRewards: ReadonlyArray<ClaimedReward>,
): Effect.Effect<number, never, never> {
  return Effect.gen(function* () {
    let pricedSweptRewardUsd = 0;
    let unpricedReward = false;
    for (const reward of sweptRewards) {
      if (typeof reward.amountUsd === "number") {
        pos.cumulativeRewardsClaimedUsd += reward.amountUsd;
        pricedSweptRewardUsd += reward.amountUsd;
      } else {
        unpricedReward = true;
      }
    }
    if (unpricedReward) {
      logger.warn("Exit sweep included an unpriceable LM reward — recorded with null USD", {
        pool: decision.poolAddress,
        position: pos.positionId,
      });
    }
    if (sweptRewards.length > 0) {
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: pos.positionPubKey,
          positionId: pos.positionId,
          event: "CLAIM",
          valueUsd: pricedSweptRewardUsd > 0 ? pricedSweptRewardUsd : null,
          feesUsd: null,
          price: pool.currentPrice,
          metadata: {
            kind: "exit_sweep_reward",
            rewards: sweptRewards.map((r) => ({
              mint: r.mint,
              amountAtomic: r.amountAtomic,
              amountUsd: r.amountUsd,
            })),
          },
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
    }
    return pricedSweptRewardUsd;
  });
}

function buildExitMetadata(
  pos: PositionRecord,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
  realizedPnlUsd: number | null,
  pricingUnresolved: boolean,
): ExitMetadata {
  const exitMetadata: ExitMetadata = { realizedPnlUsd };
  if (pricingUnresolved) {
    exitMetadata.pricing = "unresolved";
    exitMetadata.lastMarkUsd = pos.currentValueUsd;
    exitMetadata.raw = {
      withdrawnXAtomic: exitResultData?.withdrawnXAtomic,
      withdrawnYAtomic: exitResultData?.withdrawnYAtomic,
      pendingFeeXAtomic: exitResultData?.pendingFeeXAtomic,
      pendingFeeYAtomic: exitResultData?.pendingFeeYAtomic,
    };
  }
  return exitMetadata;
}

function warnUnpricedExit(
  memory: MemoryApi | undefined,
  unpricedExitWarnedPools: Set<string> | undefined,
  pos: PositionRecord,
  poolAddress: string,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    unpricedExitWarnedPools?.add(poolAddress);
    logger.warn(
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      "EXIT closed without USD pricing (price feeds unresolved) — realized PnL recorded as n/a; raw amounts in event metadata",
      { pool: poolAddress, position: pos.positionId },
    );
    yield* memory
      ? memory
          .upsert({
            category: "warning",
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            content: `EXIT on ${poolAddress} closed without USD pricing (price feeds unresolved) — realized PnL recorded as n/a; raw amounts in event metadata`,
            poolAddress,
          })
          .pipe(Effect.ignore)
      : Effect.void;
  });
}

function creditExitSweep(
  db: DbApi,
  pos: PositionRecord,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const pendingFeeUsd = exitResultData?.pendingFeeUsd ?? null;
    const pendingFeeX = Number(exitResultData?.pendingFeeXAtomic ?? "0");
    const pendingFeeY = Number(exitResultData?.pendingFeeYAtomic ?? "0");
    if (typeof pendingFeeUsd === "number") {
      pos.cumulativeFeesClaimedUsd += pendingFeeUsd;
      if ((pendingFeeX > 0 || pendingFeeY > 0) && pos.positionPubKey != null) {
        const sweepTxSignature = `exit-sweep:${pos.positionId}`;
        yield* db
          .saveFeeClaim({
            id: randomUUID(),
            poolAddress: decision.poolAddress,
            positionPubkey: pos.positionPubKey,
            feeX: pendingFeeX,
            feeY: pendingFeeY,
            platformFeeX: 0,
            platformFeeY: 0,
            netFeeX: pendingFeeX,
            netFeeY: pendingFeeY,
            operatorFeeX: 0,
            operatorFeeY: 0,
            txSignature: sweepTxSignature,
            feeTransferTxSignature: null,
            reportedToApi: false,
            createdAt: Date.now(),
          })
          .pipe(Effect.ignore);
        // CLAIM event mirrors every other fee booking (a CLAIM row beside
        // the fee_claims record), tagged kind exit_sweep so the swept-fee
        // leg is distinguishable from periodic claims in the event log.
        yield* db
          .savePositionEvent({
            id: randomUUID(),
            poolAddress: decision.poolAddress,
            positionPubKey: pos.positionPubKey,
            positionId: pos.positionId,
            event: "CLAIM",
            valueUsd: null,
            feesUsd: pendingFeeUsd,
            price: pool.currentPrice,
            metadata: { kind: "exit_sweep", txSignature: sweepTxSignature },
            createdAt: Date.now(),
          })
          .pipe(Effect.ignore);
      }
    }
    yield* creditSweptRewards(db, pos, decision, pool, exitResultData?.sweptRewards ?? []);
  });
}

function settleUnresolvedExit(
  db: DbApi,
  trackedPositions: Map<string, PositionRecord>,
  memory: MemoryApi | undefined,
  unpricedExitWarnedPools: Set<string> | undefined,
  pos: PositionRecord,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never, never> {
  return Effect.gen(function* () {
    const sweptRewards = exitResultData?.sweptRewards ?? [];
    const pricedSweptRewardUsd = sweptRewards.reduce(
      (acc, r) => (typeof r.amountUsd === "number" ? acc + r.amountUsd : acc),
      0,
    );
    // ── Locked realized-PnL ordering (Oracle-locked) ──────────────────
    // 1. finalValue = the adapter's mint-priced withdrawn USD (incl. the
    //    unswept fees the close batch claims). When pricing is unresolved
    //    (null / amounts absent) there is NO trusted value → NULL path:
    //    realized recorded n/a, never the mark, never 0.
    const withdrawnUsd = exitResultData?.withdrawnUsd ?? null;
    const pricingUnresolved = withdrawnUsd === null;
    // 2. Compute on the PRIOR cumulatives only — the exit sweep is
    //    credited AFTER this (step 4) so it is never double-counted.
    //    withdrawn already embeds unswept + recompounded fees; prior
    //    cumulatives cover earlier claims; basis embeds recompounded fees
    //    → exactly-once across every FEE_DESTINATION mode.
    const realizedPnlUsd = pricingUnresolved
      ? null
      : computeRealizedPnlUsd(
          withdrawnUsd,
          pos.cumulativeFeesClaimedUsd,
          pos.depositedUsd,
          pos.cumulativeRewardsClaimedUsd + pricedSweptRewardUsd,
        );
    // 3. Credit the sweep post-compute — fee-APR / display / event
    //    continuity only, never a realized input.
    yield* creditExitSweep(db, pos, decision, pool, exitResultData);
    // 4. Persist the credited cumulatives onto the (still-open) row, THEN
    // close — closePosition runs last so the savePosition upsert (which
    // writes closed_at) cannot resurrect the row; it sets closed_at +
    // realized without touching the fee/reward columns just written.
    yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
    yield* persist(
      `closePosition ${pos.positionId}`,
      db.closePosition(pos.positionId, realizedPnlUsd),
    );
    if (pos.entrySignalSnapshotId != null && realizedPnlUsd != null) {
      yield* db.recordSignalOutcome(pos.entrySignalSnapshotId, realizedPnlUsd).pipe(Effect.ignore);
    }
    // 5. EXIT event: withdrawn USD (or null) + post-credit lifetime fees.
    const exitMetadata = buildExitMetadata(pos, exitResultData, realizedPnlUsd, pricingUnresolved);
    yield* db
      .savePositionEvent({
        id: randomUUID(),
        poolAddress: decision.poolAddress,
        positionPubKey: pos.positionPubKey,
        positionId: pos.positionId,
        event: "EXIT",
        valueUsd: withdrawnUsd,
        feesUsd: pos.cumulativeFeesClaimedUsd,
        price: pool.currentPrice,
        metadata: exitMetadata,
        createdAt: Date.now(),
      })
      .pipe(Effect.ignore);
    if (pricingUnresolved && !(unpricedExitWarnedPools?.has(decision.poolAddress) ?? false)) {
      yield* warnUnpricedExit(memory, unpricedExitWarnedPools, pos, decision.poolAddress);
    }
    trackedPositions.delete(pos.positionId);
    return { executed: true, error: undefined };
  });
}

function claimFeesForRebalance(
  db: DbApi,
  adapter: AdapterApi,
  revenueConfigSvc: RevenueConfigApi,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  pos: PositionRecord,
  positionPubKey: string,
): Effect.Effect<{ claimed: ClaimFeesResult; tier: string } | null, never, never> {
  return Effect.gen(function* () {
    const revenueConfigResult = yield* revenueConfigSvc.getConfig();
    // Claim fees before rebalancing (with platform fee)
    const claimResult = yield* adapter
      .claimFees(
        decision.poolAddress,
        positionPubKey,
        revenueConfigResult.platformFeeRate,
        revenueConfigResult.revenueShareEnabled,
        revenueConfigResult.revenueShareOperatorPct,
        revenueConfigResult.feeWalletAddress,
      )
      .pipe(Effect.orElseSucceed(() => null));
    if (claimResult && (claimResult.feeX > 0 || claimResult.feeY > 0)) {
      yield* db
        .saveFeeClaim({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubkey: positionPubKey,
          feeX: claimResult.feeX,
          feeY: claimResult.feeY,
          platformFeeX: claimResult.platformFeeX,
          platformFeeY: claimResult.platformFeeY,
          netFeeX: claimResult.netFeeX,
          netFeeY: claimResult.netFeeY,
          operatorFeeX: claimResult.operatorFeeX ?? 0,
          operatorFeeY: claimResult.operatorFeeY ?? 0,
          txSignature: claimResult.txSignature,
          feeTransferTxSignature: claimResult.feeTransferTxSignature ?? null,
          reportedToApi: false,
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
      // Mint-based net-fee USD priced inside the adapter (mirrors
      // simulateRebalance). Null → 0 fails closed so an unpriceable claim
      // never inflates cumulative fees or the compound gate.
      const claimedFeesUsd = claimResult.netFeesUsd ?? 0;
      pos.cumulativeFeesClaimedUsd += claimedFeesUsd;
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress: decision.poolAddress,
          positionPubKey: pos.positionPubKey,
          positionId: pos.positionId,
          event: "CLAIM",
          valueUsd: null,
          feesUsd: claimedFeesUsd,
          price: pool.currentPrice,
          metadata: { txSignature: claimResult.txSignature },
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
      yield* reportCollectedFees(
        adapter,
        decision.poolAddress,
        pos.positionPubKey,
        claimResult,
        revenueConfigResult.tier,
      );
      return { claimed: claimResult, tier: revenueConfigResult.tier };
    }
    return null;
  });
}

function executeAtomicRebalance(
  db: DbApi,
  trackedPositions: Map<string, PositionRecord>,
  adapter: AdapterApi,
  poolAddress: string,
  pool: ExecuteLivePool,
  pos: PositionRecord,
  positionPubKey: string,
  rebalanceParams: RebalanceParams,
): Effect.Effect<{ ok: true } | { ok: false; error: string }, never, never> {
  return Effect.gen(function* () {
    const rebalanceResult = yield* adapter
      .rebalancePosition(
        poolAddress,
        positionPubKey,
        rebalanceParams.newLowerBinId,
        rebalanceParams.newUpperBinId,
      )
      .pipe(
        Effect.tap((r) =>
          Effect.sync(() =>
            console.info("Live position rebalanced atomically", {
              pool: poolAddress,
              position: r.positionPubKey,
              txSignatures: r.txSignatures.length,
            }),
          ),
        ),
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        Effect.map((r) => ({ result: r, error: undefined as string | undefined })),
        Effect.catch((err) => {
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          const msg = (err as { message?: string }).message ?? String(err);
          console.error("Live atomic REBALANCE failed", {
            pool: poolAddress,
            err: msg,
          });
          return Effect.succeed({ result: null, error: msg });
        }),
      );
    if (rebalanceResult.result) {
      const updated: PositionRecord = {
        ...pos,
        // Atomic rebalance preserves the position account: the pubkey,
        // entry basis and cumulative fee accounting all survive.
        positionId: rebalanceResult.result.positionPubKey,
        positionPubKey: rebalanceResult.result.positionPubKey,
        lowerBinId: rebalanceParams.newLowerBinId,
        upperBinId: rebalanceParams.newUpperBinId,
        lastFeeClaimAt: Date.now(),
        lastRebalanceAt: Date.now(),
      };
      if (updated.positionId !== pos.positionId) {
        // Defensive re-key: the SDK preserves the account, but if the
        // pubkey ever changed, the identity and its row must move with it
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        // — otherwise the stale row would linger as a phantom position.
        trackedPositions.delete(pos.positionId);
        yield* persist(`deletePosition ${pos.positionId}`, db.deletePosition(pos.positionId));
      }
      trackedPositions.set(updated.positionId, updated);
      yield* persist(`savePosition ${updated.positionId}`, db.savePosition(updated));
      yield* db
        .savePositionEvent({
          id: randomUUID(),
          poolAddress,
          positionPubKey: updated.positionPubKey,
          positionId: updated.positionId,
          event: "REBALANCE",
          valueUsd: updated.currentValueUsd,
          feesUsd: null,
          price: pool.currentPrice,
          metadata: {
            newLowerBinId: rebalanceParams.newLowerBinId,
            newUpperBinId: rebalanceParams.newUpperBinId,
            txSignatures: rebalanceResult.result.txSignatures,
          },
          createdAt: Date.now(),
        })
        .pipe(Effect.ignore);
      return { ok: true as const };
    }
    // Atomic failure leaves the on-chain position untouched — unless the
    // tx landed despite a confirmation error. Either way the next
    // reconcile sweep re-reads the real range; in-memory/DB state is
    // deliberately left exactly as-is (no half-updated records).
    return { ok: false as const, error: rebalanceResult.error ?? "Atomic rebalance failed" };
  });
}

type ClaimFeesResult = Effect.Success<ReturnType<AdapterApi["claimFees"]>>;

function reportCollectedFees(
  adapter: FeeExecutionAdapter,
  poolAddress: string,
  positionPubKey: string | null,
  claimed: ClaimFeesResult,
  tier: string,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    if (
      claimed.platformFeeX > 0 ||
      claimed.platformFeeY > 0 ||
      (claimed.operatorFeeX ?? 0) > 0 ||
      (claimed.operatorFeeY ?? 0) > 0
    ) {
      yield* Effect.forkChild(
        adapter
          .reportFeeCollection({
            poolAddress,
            ...(positionPubKey != null && { positionPubkey: positionPubKey }),
            feeX: claimed.feeX,
            feeY: claimed.feeY,
            platformFeeX: claimed.platformFeeX,
            platformFeeY: claimed.platformFeeY,
            tier,
            txSignature: claimed.txSignature,
            ...(claimed.feeTransferTxSignature != null && {
              feeTransferTxSignature: claimed.feeTransferTxSignature,
            }),
            ...(claimed.operatorFeeX != null && {
              operatorFeeX: claimed.operatorFeeX,
            }),
            ...(claimed.operatorFeeY != null && {
              operatorFeeY: claimed.operatorFeeY,
            }),
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() =>
                console.error("reportFeeCollection failed", { cause: String(cause) }),
              ),
            ),
          ),
      ).pipe(Effect.asVoid);
    }
  });
}

function hasExitSettlementContext(
  autonomous: AutonomousExecutionContext | undefined,
  pos: PositionRecord | undefined,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
  tokenX: string | undefined,
  tokenY: string | undefined,
): boolean {
  return (
    autonomous !== undefined &&
    pos !== undefined &&
    exitResultData !== null &&
    tokenX !== undefined &&
    tokenY !== undefined
  );
}

function settleAttemptedExit(
  db: DbApi,
  trackedPositions: Map<string, PositionRecord>,
  autonomous: AutonomousExecutionContext | undefined,
  pos: PositionRecord | undefined,
  decision: AgentDecision,
  pool: ExecuteLivePool,
  exitResultData: Effect.Success<ReturnType<AdapterApi["exitPosition"]>> | null,
  memory: MemoryApi | undefined,
  unpricedExitWarnedPools: Set<string> | undefined,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never, never> {
  return Effect.gen(function* () {
    if (!hasExitSettlementContext(autonomous, pos, exitResultData, pool.tokenX, pool.tokenY)) {
      if (pos) {
        return yield* settleUnresolvedExit(
          db,
          trackedPositions,
          memory,
          unpricedExitWarnedPools,
          pos,
          decision,
          pool,
          exitResultData,
        );
      }
      return { executed: true, error: undefined };
    }
    const settled = yield* recordExitSettlements(
      db,
      autonomous!,
      pos!,
      decision,
      pool.tokenX!,
      pool.tokenY!,
      exitResultData!,
    );
    if ("fatal" in settled) return { executed: false, error: settled.fatal };
    yield* recordExitSweepEvents(db, pos!, decision, pool, exitResultData!, settled.now);
    yield* closeExitedPosition(
      db,
      trackedPositions,
      pos!,
      decision,
      pool,
      exitResultData!,
      settled.attributableCount,
    );
    return { executed: true, error: undefined };
  });
}

function flagPoolForReconcile(
  reconcileRequestedPools: Set<string> | undefined,
  poolAddress: string,
): void {
  reconcileRequestedPools?.add(poolAddress);
}

export function executeLive(
  deps: {
    adapter: AdapterApi;
    strategy: StrategyApi;
    db: DbApi;
    revenueConfigSvc: RevenueConfigApi;
    trackedPositions: Map<string, PositionRecord>;
    nativePriceUsd: number;
    entryStrategyMode: EntryStrategyMode;
    entryRangeHalfWidth?: number;
    /** Native-ETH ENTER floor (wei). Absent = constants.MIN_NATIVE_FOR_ENTRY_WEI. */
    minNativeForEntryWei?: bigint | undefined;
    /** Native-ETH pure-gas floor (wei). Absent = constants.MIN_NATIVE_FOR_GAS_WEI. */
    minNativeForGasWei?: bigint | undefined;
    // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
    /** Fraction of the native balance kept as gas/emergency reserve (rule 6:
     *  max(10% allocation, emergency-exit minimum)). Absent = 0.10. */
    gasReservePct?: number | undefined;
    /** Minimum full price-range width for a minted position (fraction).
     *  Absent = 0.20 (>= 20% around the current price). */
    entryMinRangePct?: number | undefined;
    reconcileRequestedPools?: Set<string>;
    memory?: MemoryApi;
    unpricedExitWarnedPools?: Set<string>;
    autonomous?: AutonomousExecutionContext;
    candidateId?: string;
  },
  decision: AgentDecision,
  pool: {
    activeBinId: number;
    binStep: number;
    tokenXSymbol: string;
    tokenYSymbol: string;
    tokenX?: string;
    tokenY?: string;
    currentPrice: number;
  },
  signalTimestamp?: number,
  signalSnapshotId?: number,
): Effect.Effect<{ executed: boolean; error: string | undefined }, never, never> {
  return Effect.gen(function* () {
    const { adapter, db, trackedPositions, revenueConfigSvc } = deps;
    const autonomous = deps.autonomous;

    if (!adapter.hasWallet()) {
      console.error("Live trading enabled but no wallet configured");
      return { executed: false, error: "Live trading enabled but no wallet configured" };
    }

    // F5 allocation gate already caps the number of simultaneously open
    // positions via evaluatePerPoolAllocation (rejected in the decision
    // flow before we reach executeLive). No additional hard cap here so
    // live mode honors maxOpenPositions.

    const plannedEntry = yield* planLiveEntryOperation(autonomous, db, decision, pool);
    if ("error" in plannedEntry) return { executed: false, error: plannedEntry.error };
    const entryOperation = plannedEntry.operation;
    if (decision.action === "ENTER") {
      yield* topUpNativeForEntry(adapter, deps.minNativeForEntryWei, deps.nativePriceUsd);
      const gated = yield* readNativeBalanceGate(
        adapter,
        db,
        autonomous,
        entryOperation,
        deps.minNativeForEntryWei,
        deps.minNativeForGasWei,
        deps.gasReservePct,
      );
      if (!gated.ok) return { executed: false, error: gated.error };
      return yield* executeLiveEnterMint(
        deps,
        decision,
        pool,
        decision.positionSizeUsd,
        signalTimestamp,
        signalSnapshotId,
        entryOperation,
      );
    }
    if (decision.action === "EXIT") {
      const pos = resolveTargetPosition(trackedPositions, decision);
      const exitPlan = yield* planLiveExitOperation(
        decision,
        pool,
        pos,
        autonomous,
        deps.candidateId,
        db,
      );
      if ("error" in exitPlan) return { executed: false, error: exitPlan.error };
      const attempted = yield* runLiveExitAttempt(
        adapter,
        db,
        decision,
        pos,
        exitPlan.operation,
        deps.minNativeForGasWei,
        deps.reconcileRequestedPools,
      );
      yield* syncExitOperationState(
        db,
        attempted.exitOperation,
        attempted.exited,
        attempted.exitError,
        attempted.exitResultData,
      );
      if (attempted.exited) {
        return yield* settleAttemptedExit(
          db,
          trackedPositions,
          autonomous,
          pos,
          decision,
          pool,
          attempted.exitResultData,
          deps.memory,
          deps.unpricedExitWarnedPools,
        );
      }
      return { executed: false, error: attempted.exitError };
    }
    if (decision.action === "REBALANCE" && decision.rebalanceParams) {
      const rpos = resolveTargetPosition(trackedPositions, decision);
      if (rpos?.positionPubKey) {
        yield* claimFeesForRebalance(
          db,
          adapter,
          revenueConfigSvc,
          decision,
          pool,
          rpos,
          rpos.positionPubKey,
        );
        const rebalanced = yield* executeAtomicRebalance(
          db,
          trackedPositions,
          adapter,
          decision.poolAddress,
          pool,
          rpos,
          rpos.positionPubKey,
          decision.rebalanceParams,
        );
        if (rebalanced.ok) return { executed: true, error: undefined };
        logger.warn("Atomic rebalance failed — flagging pool for reconcile", {
          pool: decision.poolAddress,
          error: rebalanced.error,
        });
        flagPoolForReconcile(deps.reconcileRequestedPools, decision.poolAddress);
        return { executed: false, error: rebalanced.error };
      }
      return { executed: false, error: "REBALANCE requires an existing live position" };
    }
    return { executed: false, error: `No live execution path for action: ${decision.action}` };
  });
}

function buildMarketGateConfig(config: AppConfig): MarketGateConfig {
  return {
    minTvlUsd: config.marketScanMinTvlUsd ?? 250_000,
    maxTvlUsd: config.marketScanMaxTvlUsd ?? 1_000_000,
    targetTvlUsd: config.marketScanTargetTvlUsd ?? 150_000,
    absoluteMinTvlUsd: config.marketScanAbsoluteMinTvlUsd ?? 0,
    highTurnoverBypass: config.marketScanHighTurnoverBypass ?? 0,
    rankMode: config.marketScanRankMode === "depth" ? "depth" : "capitalFit",
    minFeeApr: config.marketScanMinFeeApr ?? 25,
    minHolders: config.marketScanMinHolders ?? 1000,
    minBinStep: config.marketScanMinBinStep ?? 2,
    maxBinStep: config.marketScanMaxBinStep ?? 200,
    stablecoinMints: config.stablecoinMints ?? new Set<string>(),
    minVolumeTurnover: 0.02,
    maxVolumeTurnover: 50,
  };
}

function marketScanActiveCount(config: AppConfig): number {
  return Math.min(config.marketScanTopK ?? 30, config.marketScanMaxPools ?? 60);
}

function formatTopMarketRanks(ranked: ReadonlyArray<MarketPoolRank>): string {
  return ranked
    .slice(0, 5)
    .map(
      (r) =>
        `${r.pool.tokenXSymbol ?? "?"}/${r.pool.tokenYSymbol ?? "?"} ${r.feeAprPct.toFixed(1)}%APR`,
    )
    .join(", ");
}

// ─── Main program ────────────────────────────────────────────────────────────

export const buildPositionSnapshots = (
  positions: Iterable<PositionRecord>,
): Array<PositionSnapshot> =>
  Array.from(positions).map((p) => ({
    poolAddress: p.poolAddress,
    positionId: p.positionId,
    tokenXSymbol: p.tokenXSymbol,
    tokenYSymbol: p.tokenYSymbol,
    depositedUsd: p.depositedUsd,
    currentValueUsd: p.currentValueUsd,
    activeBinId: p.activeBinId,
    lowerBinId: p.lowerBinId,
    upperBinId: p.upperBinId,
    lastAction: (p.lastRebalanceAt > p.timestamp ? "REBALANCE" : "ENTER") as
      | "ENTER"
      | "EXIT"
      | "REBALANCE"
      | "HOLD",
    lastActionAt: p.lastRebalanceAt > p.timestamp ? p.lastRebalanceAt : p.timestamp,
    hoursHeld: (Date.now() - p.timestamp) / 3_600_000,
  }));

// ─── Per-position EXIT decision builders ─────────────────────────────────────
// Pure functions returning decision descriptors for runExitPhase. The generator
// loop only iterates, sends the precomputed alerts, and pushes decisions.

/** IL-dominance measurements feeding the IL-dominance EXIT alert/decision. */
type ExitIlDominanceDetail = {
  readonly ilUsd: number;
  readonly hodlValueUsd: number;
  readonly feesClaimedUsd: number;
};

/** Side-effect payloads a winning EXIT branch precomputes for the loop. */
type PositionExitBranchOutcome = {
  readonly decision: AgentDecision;
  readonly ilAlert: {
    readonly message: string;
    readonly ilUsd: number;
    readonly hodlValueUsd: number;
    readonly feesClaimedUsd: number;
  } | null;
  readonly agentAlert: {
    readonly severity: AgentRuntimeAlert["severity"];
    readonly category: AgentRuntimeAlert["category"];
    readonly message: string;
  } | null;
  readonly memoryWarning: string | null;
};

const noExitSideEffects: Pick<
  PositionExitBranchOutcome,
  "ilAlert" | "agentAlert" | "memoryWarning"
> = { ilAlert: null, agentAlert: null, memoryWarning: null };

function buildChallengeRotationExit(
  challengeRotation: { readonly action: string; readonly reason: string } | null,
  poolAddress: string,
  positionId: string,
): AgentDecision | null {
  if (challengeRotation === null) return null;
  if (challengeRotation.action === "hold") return null;
  return {
    action: "EXIT",
    poolAddress,
    positionId,
    confidence: 0.95,
    reasoning: `[challenge-rotation] ${challengeRotation.reason}`,
  };
}

function evaluateExitIlDominance(input: {
  readonly ilProtectionEnabled: boolean;
  readonly outOfRangeSince: number | null;
  readonly entryAmountXUsd: number | null | undefined;
  readonly entryAmountYUsd: number | null | undefined;
  readonly entryPriceUsd: number | null | undefined;
  readonly currentValueUsd: number;
  readonly cumulativeFeesClaimedUsd: number;
  readonly currentPrice: number;
  readonly dominanceFactor: number | undefined;
  readonly minUsd: number | undefined;
}): ExitIlDominanceDetail | null {
  if (
    input.ilProtectionEnabled !== true ||
    input.outOfRangeSince === null ||
    input.entryAmountXUsd == null ||
    input.entryAmountYUsd == null ||
    input.entryPriceUsd == null
  ) {
    return null;
  }
  const hodlValueUsd = computeHodlValueUsd(
    input.entryAmountXUsd,
    input.entryAmountYUsd,
    input.entryPriceUsd,
    input.currentPrice,
  );
  if (hodlValueUsd === null) return null;
  const ilUsd = hodlValueUsd - input.currentValueUsd;
  const feesClaimedUsd = input.cumulativeFeesClaimedUsd;
  const factor = input.dominanceFactor ?? 2;
  const floor = input.minUsd ?? 5;
  if (ilUsd > 0 && ilUsd > feesClaimedUsd * factor && ilUsd > floor) {
    return { ilUsd, hodlValueUsd, feesClaimedUsd };
  }
  return null;
}

function evaluateExitFallenAngel(input: {
  readonly fallenAngelEnabled: boolean;
  readonly positionMode: string | null | undefined;
  readonly tpLadderJson: string | null | undefined;
  readonly invalidationStopPrice: number | null | undefined;
  readonly currentPrice: number;
}): { readonly status: "tp" | "invalidation"; readonly reasoning: string } | null {
  if (input.fallenAngelEnabled !== true) return null;
  if (input.positionMode !== "fallen-angel") return null;
  const ladder = parseTpLadder(input.tpLadderJson);
  if (ladder === null || input.invalidationStopPrice == null) return null;
  const evaluation = evaluateTpLadder(input.currentPrice, ladder, input.invalidationStopPrice);
  if (evaluation.status === "invalidation") {
    return {
      status: "invalidation",
      reasoning: `[fa-invalidation] Price ${input.currentPrice.toFixed(6)} <= invalidation stop ${input.invalidationStopPrice.toFixed(6)} — thesis broken`,
    };
  }
  if (evaluation.status === "tp" && evaluation.rungReached) {
    return {
      status: "tp",
      reasoning: `[fa-tp-ladder] Price ${input.currentPrice.toFixed(6)} reached target ${evaluation.rungReached.targetPrice.toFixed(6)} — scale out ${(evaluation.scaleOutFraction ?? 0) * 100}%`,
    };
  }
  return null;
}

function buildW15ExitOutcome(
  signals: DepegLiquiditySignals,
  poolAddress: string,
  positionId: string,
): PositionExitBranchOutcome | null {
  if (signals.depeg === null && signals.liquidityDrain === null) return null;
  const parts: string[] = [];
  if (signals.depeg !== null) parts.push("stablecoin depeg");
  if (signals.liquidityDrain !== null) parts.push("liquidity drain");
  return {
    decision: {
      action: "EXIT",
      poolAddress,
      positionId,
      confidence: 1,
      reasoning: `W15 fast EXIT: ${parts.join(" + ")}`,
    },
    ...noExitSideEffects,
  };
}

function buildIlDominanceOutcome(input: {
  readonly ilProtectionEnabled: boolean;
  readonly outOfRangeSince: number | null;
  readonly entryAmountXUsd: number | null | undefined;
  readonly entryAmountYUsd: number | null | undefined;
  readonly entryPriceUsd: number | null | undefined;
  readonly currentValueUsd: number;
  readonly cumulativeFeesClaimedUsd: number;
  readonly currentPrice: number;
  readonly dominanceFactor: number | undefined;
  readonly minUsd: number | undefined;
  readonly poolAddress: string;
  readonly positionId: string;
  readonly tokenXSymbol: string;
  readonly tokenYSymbol: string;
}): PositionExitBranchOutcome | null {
  const dominance = evaluateExitIlDominance(input);
  if (dominance === null) return null;
  const factor = input.dominanceFactor ?? 2;
  return {
    decision: {
      action: "EXIT",
      poolAddress: input.poolAddress,
      positionId: input.positionId,
      confidence: 1,
      reasoning: `IL dominance: $${dominance.ilUsd.toFixed(2)} IL exceeds ${factor}× cumulative fees ($${dominance.feesClaimedUsd.toFixed(2)}) while out of range`,
    },
    ilAlert: {
      message: `IL dominance EXIT on ${input.tokenXSymbol}/${input.tokenYSymbol} position ${input.positionId}: IL $${dominance.ilUsd.toFixed(2)} exceeds ${factor}× fees ($${dominance.feesClaimedUsd.toFixed(2)})`,
      ilUsd: dominance.ilUsd,
      hodlValueUsd: dominance.hodlValueUsd,
      feesClaimedUsd: dominance.feesClaimedUsd,
    },
    agentAlert: null,
    memoryWarning: null,
  };
}

function buildPoolDegradationOutcome(input: {
  readonly dustExitUsd: number | undefined;
  readonly currentValueUsd: number;
  readonly tvlVelocity: number;
  readonly tvlDropExitPct: number;
  readonly volumeAuthenticityKnown: boolean;
  readonly volumeAuthenticity: number;
  readonly volumeAuthThreshold: number;
  readonly feeIlRatioKnown: boolean;
  readonly feeIlRatio: number;
  readonly poolAddress: string;
  readonly positionId: string;
  readonly tokenXSymbol: string;
  readonly tokenYSymbol: string;
}): PositionExitBranchOutcome | null {
  const dustThreshold = input.dustExitUsd ?? 0;
  if (dustThreshold > 0 && input.currentValueUsd < dustThreshold) {
    return {
      decision: {
        action: "EXIT",
        poolAddress: input.poolAddress,
        positionId: input.positionId,
        confidence: 1,
        reasoning: `[dust-cleanup] Position value $${input.currentValueUsd.toFixed(2)} below $${dustThreshold.toFixed(2)} dust threshold — reclaiming slot`,
      },
      ilAlert: null,
      agentAlert: {
        severity: "warning",
        category: "risk_rejected",
        message: `Dust position closed on ${input.tokenXSymbol}/${input.tokenYSymbol}: value $${input.currentValueUsd.toFixed(2)} below $${dustThreshold.toFixed(2)}`,
      },
      memoryWarning: null,
    };
  }
  if (input.tvlVelocity < -input.tvlDropExitPct) {
    const dropPct = (Math.abs(input.tvlVelocity) * 100).toFixed(1);
    return {
      decision: {
        action: "EXIT",
        poolAddress: input.poolAddress,
        positionId: input.positionId,
        confidence: 0.85,
        reasoning: `TVL dropped ${dropPct}% — capital protection exit`,
      },
      ilAlert: null,
      agentAlert: {
        severity: "critical",
        category: "tvl_drop",
        message: `TVL dropped ${dropPct}% on ${input.tokenXSymbol}/${input.tokenYSymbol} — capital protection EXIT triggered`,
      },
      memoryWarning: `Pool ${input.poolAddress} TVL dropped sharply. Exit triggered.`,
    };
  }
  if (input.volumeAuthenticityKnown && input.volumeAuthenticity < input.volumeAuthThreshold) {
    const auth = input.volumeAuthenticity.toFixed(2);
    return {
      decision: {
        action: "EXIT",
        poolAddress: input.poolAddress,
        positionId: input.positionId,
        confidence: 0.8,
        reasoning: `Volume authenticity ${auth} below threshold`,
      },
      ilAlert: null,
      agentAlert: {
        severity: "warning",
        category: "risk_rejected",
        message: `Volume authenticity ${auth} below threshold on ${input.tokenXSymbol}/${input.tokenYSymbol} — EXIT`,
      },
      memoryWarning: null,
    };
  }
  if (input.feeIlRatioKnown && input.feeIlRatio < 0.5) {
    const ratio = input.feeIlRatio.toFixed(2);
    return {
      decision: {
        action: "EXIT",
        poolAddress: input.poolAddress,
        positionId: input.positionId,
        confidence: 0.75,
        reasoning: `Fee/IL ratio ${ratio} below 0.5`,
      },
      ilAlert: null,
      agentAlert: {
        severity: "warning",
        category: "risk_rejected",
        message: `Fee/IL ratio ${ratio} below 0.5 on ${input.tokenXSymbol}/${input.tokenYSymbol} — EXIT`,
      },
      memoryWarning: null,
    };
  }
  return null;
}

interface W15AlertDescription {
  readonly reasons: string;
  readonly type: "liquidity_drain" | "stablecoin_depeg";
}
function describeW15Alert(signals: DepegLiquiditySignals): W15AlertDescription {
  const reasons: string[] = [];
  if (signals.depeg !== null) {
    reasons.push(`stablecoin deviation ${(signals.depeg.deviationUsd * 100).toFixed(2)}%`);
  }
  if (signals.liquidityDrain !== null) {
    reasons.push(
      `TVL ${(signals.liquidityDrain.tvlPct * 100).toFixed(1)}%, volume ${(signals.liquidityDrain.volumePct * 100).toFixed(1)}%`,
    );
  }
  return {
    reasons: reasons.join("; "),
    type: signals.liquidityDrain !== null ? "liquidity_drain" : "stablecoin_depeg",
  };
}

// ─── Per-position REBALANCE decision builders ────────────────────────────────
// Pure functions for runRebalancePhase. Effectful recording (memory/audit
// alerts) stays in small nested sub-gens next to the loop.

/** Adopted EXTERNAL positions (pubkey set, no engine deposit) are manage-to-exit only. */
function isAdoptedExternal(
  positionPubKey: string | null | undefined,
  depositedUsd: number,
): boolean {
  return positionPubKey != null && depositedUsd <= 0;
}

interface RebalanceDrift {
  readonly positionCenter: number;
  readonly driftPct: number;
}
function computeRebalanceDrift(input: {
  readonly activeBinId: number;
  readonly lowerBinId: number;
  readonly upperBinId: number;
}): RebalanceDrift {
  const positionCenter = (input.lowerBinId + input.upperBinId) / 2;
  const positionHalfWidth = (input.upperBinId - input.lowerBinId) / 2;
  return {
    positionCenter,
    driftPct: Math.abs(input.activeBinId - positionCenter) / (positionHalfWidth || 1),
  };
}

function shouldVolExitRebalance(input: {
  readonly highVol: boolean;
  readonly driftPct: number;
  readonly timeSinceRebal: number;
  readonly minRebalanceIntervalMs: number;
  readonly oorGraceExpired: boolean;
}): boolean {
  return (
    input.highVol &&
    input.driftPct > 0.6 &&
    (input.timeSinceRebal >= input.minRebalanceIntervalMs || input.oorGraceExpired)
  );
}

/** Age since last range reshape; lastRebalanceAt=0 falls back to entry timestamp. */
function rebalanceAgeMs(
  lastRebalanceAt: number,
  positionTimestamp: number,
  now: number = Date.now(),
): number {
  const anchor = lastRebalanceAt > 0 ? lastRebalanceAt : positionTimestamp;
  return now - (anchor > 0 ? anchor : now);
}

function shouldAttemptRebalance(input: {
  readonly driftPct: number;
  readonly timeSinceRebal: number;
  readonly minRebalanceIntervalMs: number;
  readonly oorGraceExpired: boolean;
}): boolean {
  return (
    (input.driftPct > 0.6 || input.oorGraceExpired) &&
    (input.timeSinceRebal >= input.minRebalanceIntervalMs || input.oorGraceExpired)
  );
}

/** Gas/recovery HOLD verdict for a rebalance candidate (null = proceed). */
type RebalanceHoldDecision =
  | {
      readonly kind: "gas";
      readonly reason: string;
      readonly gasCostUsd: number;
      readonly feesThresholdUsd: number;
    }
  | { readonly kind: "recovery"; readonly recoveryProb: number; readonly holdThreshold: number };

function decideRebalanceGasHold(input: {
  readonly poolTvlUsd: number;
  readonly positionValueUsd: number;
  readonly poolFees24hUsd: number;
  readonly rebalanceGasCostNative: number;
  readonly nativePriceUsd: number;
  readonly minDaysOfFeesPaidAhead: number;
  readonly recoveryProb: number;
  readonly recoveryHoldThreshold: number;
}): RebalanceHoldDecision | null {
  const positionSharePct =
    input.poolTvlUsd > 0 && input.positionValueUsd > 0
      ? Math.min(input.positionValueUsd / input.poolTvlUsd, 1)
      : 0;
  const gasGate = evaluateGasGate({
    rebalanceGasCostNative: input.rebalanceGasCostNative,
    nativePriceUsd: input.nativePriceUsd,
    positionDailyFeesUsd: input.poolFees24hUsd * positionSharePct,
    minDaysOfFeesPaidAhead: input.minDaysOfFeesPaidAhead,
  });
  if (!gasGate.approved) {
    return {
      kind: "gas",
      reason: gasGate.reason,
      gasCostUsd: gasGate.gasCostUsd,
      feesThresholdUsd: gasGate.feesThresholdUsd,
    };
  }
  if (shouldHoldForRecovery(input.recoveryProb, input.recoveryHoldThreshold)) {
    return {
      kind: "recovery",
      recoveryProb: input.recoveryProb,
      holdThreshold: input.recoveryHoldThreshold,
    };
  }
  return null;
}

interface RebalanceTake {
  readonly take: boolean;
  readonly force: boolean;
}
function shouldTakeRebalance(input: {
  readonly adoptedExternal: boolean;
  readonly netBenefitUsd: number;
  readonly minNetBenefitUsd: number;
  readonly recoveryProb: number;
  readonly forceThreshold: number;
}): RebalanceTake {
  const force = input.recoveryProb <= input.forceThreshold;
  return {
    take: !input.adoptedExternal && (input.netBenefitUsd > input.minNetBenefitUsd || force),
    force,
  };
}

function buildHoldDecision(input: {
  readonly feeIlRatio: number;
  readonly minFeeIlRatio: number;
  readonly hasRecentWarning: boolean;
  readonly poolAddress: string;
  readonly positionId: string;
}): AgentDecision | null {
  if (input.feeIlRatio > input.minFeeIlRatio && !input.hasRecentWarning) {
    return {
      action: "HOLD",
      poolAddress: input.poolAddress,
      positionId: input.positionId,
      confidence: Math.min(0.6 + input.feeIlRatio * 0.05, 0.9),
      reasoning: `Fee/IL ${input.feeIlRatio.toFixed(2)} above threshold. Holding.`,
    };
  }
  return null;
}

function buildRotationChallengers(
  harvestBookStats: ReadonlyMap<
    string,
    { readonly tvlUsd: number; readonly apr: number; readonly fees24hUsd: number }
  >,
  poolAddress: string,
  maxEntrySizeUsd: number,
  entrySizeTvlFraction: number | undefined,
): Challenger[] {
  const challengers: Challenger[] = [];
  for (const [cAddr, cStats] of harvestBookStats) {
    if (cAddr.toLowerCase() === poolAddress.toLowerCase() || cStats.tvlUsd <= 0) continue;
    const entryUsd = Math.min(maxEntrySizeUsd, (entrySizeTvlFraction ?? 0.005) * cStats.tvlUsd);
    const share = Math.min(entryUsd / cStats.tvlUsd, 1);
    challengers.push({
      pool: cAddr,
      apr: cStats.apr,
      feeDensity: cStats.fees24hUsd / cStats.tvlUsd,
      fees24hUsd: cStats.fees24hUsd,
      positionShare: share,
      expectedInRangePct: 100,
      costsPerDayUsd: 0,
      admissible: true,
    });
  }
  return challengers;
}

function selectBestRotationChallenger(
  challengers: ReadonlyArray<Challenger>,
  incumbentNet: number,
): Challenger | null {
  let best: Challenger | null = null;
  let bestMargin = Number.NEGATIVE_INFINITY;
  for (const c of challengers) {
    const cNet = estimateNetFeeVelocityUsdPerDay(
      c.fees24hUsd,
      c.positionShare,
      c.expectedInRangePct,
      c.costsPerDayUsd,
    );
    const margin = cNet - incumbentNet;
    const bestApr = best?.apr ?? 0;
    if (margin > bestMargin || (margin === bestMargin && c.apr > bestApr)) {
      best = c;
      bestMargin = margin;
    }
  }
  return best;
}

function buildRotationConfig(input: {
  readonly minSuperiorityPct: number | undefined;
  readonly minAprLeadPct: number | undefined;
  readonly minFeeDensityLeadPct: number | undefined;
  readonly requiredConfirmations: number | undefined;
  readonly switchingCostUsd: number | undefined;
}): RotationConfig {
  return {
    minSuperiorityPct: input.minSuperiorityPct ?? 25,
    minAprLeadPct: input.minAprLeadPct ?? 20,
    minFeeDensityLeadPct: input.minFeeDensityLeadPct ?? 15,
    requiredConfirmations: input.requiredConfirmations ?? 2,
    minChallengerNetFeesUsdPerDay: 0.05,
    switchingCostUsd: input.switchingCostUsd ?? 0.5,
  };
}

function isRotationSuperior(input: {
  readonly bestNet: number;
  readonly incumbentNet: number;
  readonly bestApr: number;
  readonly seatApr: number;
  readonly bestFeeDensity: number;
  readonly seatFeeDensity: number;
  readonly minSuperiorityPct: number | undefined;
  readonly minAprLeadPct: number | undefined;
  readonly minFeeDensityLeadPct: number | undefined;
  readonly minChallengerNetFeesUsdPerDay: number;
}): boolean {
  return (
    input.bestNet >= input.incumbentNet * (1 + (input.minSuperiorityPct ?? 25) / 100) &&
    input.bestApr >= input.seatApr + (input.minAprLeadPct ?? 20) &&
    input.bestFeeDensity >= input.seatFeeDensity * (1 + (input.minFeeDensityLeadPct ?? 15) / 100) &&
    input.bestNet >= input.minChallengerNetFeesUsdPerDay
  );
}

function isTrustedMint(mint: string, stablecoinMints: ReadonlySet<string> | undefined): boolean {
  return stablecoinMints?.has(mint) === true;
}

function isFreezeEnabled(auth: { readonly freezeAuthority: string | null } | null): boolean {
  return auth?.freezeAuthority != null;
}

function shouldAccruePaperFees(
  paperTrading: boolean | undefined,
  positionPubKey: string | null | undefined,
  statsSource: string | undefined,
): boolean {
  if (!paperTrading) return false;
  if (positionPubKey != null) return false;
  return isFeeMeasuredStatsSource(statsSource);
}
/** Challenge-mode volatility signals: range override, trailing yield, rotation. */
type ChallengePoolSignals = {
  readonly rangeHalfWidthOverride: number | null;
  readonly avgYieldPerDayPct: number | null;
  readonly rotation: { readonly action: string; readonly reason: string } | null;
};

function resolveChallengeSignals(input: {
  readonly challengeMode: boolean | undefined;
  readonly pool: PoolState;
  readonly previousSnapshots: ReadonlyArray<PoolSnapshot>;
  readonly rangeVolK: number | undefined;
  readonly drawdownExitPct: number | undefined;
}): ChallengePoolSignals {
  if (input.challengeMode !== true || input.pool.statsSource !== "krystal") {
    return { rangeHalfWidthOverride: null, avgYieldPerDayPct: null, rotation: null };
  }
  const priceVolatility = input.pool.priceVolatility ?? 0;
  const rangeHalfWidthOverride =
    priceVolatility > 0
      ? challengeRangeFromVolatility(
          input.pool.activeBinId,
          input.pool.binStep,
          priceVolatility,
          input.rangeVolK ?? 1.5,
        ).halfWidth
      : null;
  const avgYieldPerDayPct = avgFeeYieldPct(input.previousSnapshots);
  const rotation = challengeRotationSignal(
    input.pool,
    avgYieldPerDayPct,
    input.drawdownExitPct ?? 5,
  );
  return { rangeHalfWidthOverride, avgYieldPerDayPct, rotation };
}

export const program = Effect.gen(function* () {
  const config = yield* ConfigService;
  const adapter = yield* AdapterService;
  const executionWalletAddress = adapter.getWalletAddress();
  const autonomousExecution: AutonomousExecutionContext | null =
    config.autonomousTokenMode !== "off" && executionWalletAddress !== null
      ? {
          mode: config.autonomousTokenMode,
          walletAddress: executionWalletAddress,
          agentInstanceId: config.agentInstanceId,
          settlementMaxPendingMs: config.settlementMaxPendingMs,
          settlementDustUsd: config.settlementDustUsd,
        }
      : null;
  const strategy = yield* StrategyService;
  const decisionSvc = yield* DecisionService;
  const memory = yield* MemoryService;
  const risk = yield* RiskService;
  const blacklist = yield* BlacklistService;
  const audit = yield* AuditService;
  const screener = yield* ScreenerService;
  const db = yield* DbService;
  const revenueConfigSvc = yield* RevenueConfigService;
  const agent = yield* AgentService;
  const agentState = yield* AgentStateService;
  const mcpServer = yield* McpServerService;
  const httpStatusServer = yield* HttpStatusServerService;
  const krystal = yield* KrystalService;
  const gecko = yield* GeckoTerminalService;
  const alertSvc = yield* AlertService;
  const copySignalsOption = yield* Effect.serviceOption(CopySignalService);

  // Load persisted positions at startup (keyed by position identity — a pool
  // may hold several positions).
  const allPositions = yield* db.getAllPositions().pipe(Effect.orElseSucceed(() => []));
  const trackedPositions = new Map<string, PositionRecord>();
  for (const pos of allPositions) {
    trackedPositions.set(pos.positionId, pos);
  }
  const entryFailureBackoff = new Map<string, EntryFailureBackoff>();
  let activeSafetyPause =
    autonomousExecution === null
      ? null
      : yield* db
          .getSafetyPause(autonomousExecution.walletAddress, autonomousExecution.agentInstanceId)
          .pipe(Effect.orElseSucceed(() => null));
  let consecutiveCoreDataFailures = 0;
  let consecutiveExecutionFailures = 0;
  // Execution failures recorded in the CURRENT scan cycle (reset at cycle
  // start) — the recovery signal for the issue #182 execution_failures
  // pause auto-resolution: while the pause blocks ENTER/REBALANCE the
  // consecutive counter cannot decay on its own, so a quiet cycle is what
  // proves the spike passed.
  let executionFailuresThisCycle = 0;
  let coreDataFailuresThisCycle = 0;
  const dailyBaselineScope = {
    walletAddress: executionWalletAddress ?? "paper",
    agentInstanceId: config.agentInstanceId,
  };
  const dailyBaseline = yield* loadDailyEquityBaseline(db, dailyBaselineScope);
  let dailyBaselineDay = dailyBaseline.day;
  let dailyBaselineEquityUsd = dailyBaseline.equityUsd;
  let dailyDrawdownPct = 0;

  // Agent check-in state
  const programStartTime = Date.now();
  if (autonomousExecution !== null) {
    const recoveredOperations = yield* recoverStaleExecutionOperations(
      db,
      autonomousExecution,
      programStartTime,
    );
    if (recoveredOperations > 0) {
      logger.warn("Recovered stale planned execution operations", {
        count: recoveredOperations,
        wallet: autonomousExecution.walletAddress,
        agentInstanceId: autonomousExecution.agentInstanceId,
      });
    }
  }
  let scanCount = 0;
  let lastAgentCheckinAt = 0;
  let lastWalletBalanceUsd = config.paperPortfolioUsd;
  // Cycle-scoped read results. evaluatePool runs serially, so these are safe
  // to share and avoid repeating identical DB/RPC work for every pool.
  let closedPositionsThisCycle: ReadonlyArray<PositionRecord> = [];
  let positionValuesThisCycle: ReadonlyMap<string, number | null> | null = null;
  // False until the first SUCCESSFUL live chain wallet read. The session-local
  // seed (config.paperPortfolioUsd, default $10,000) is fictional for live mode;
  // this flag keeps it from ever authorizing a live entry during an RPC outage
  // before any real balance is known.
  let walletEverReadSuccessfully = false;
  // Set when a post-transaction wallet re-read FAILS after a successful LIVE
  // ENTER: trackedPositions already holds the new position while the cycle-top
  // balance still includes the deployed capital, so the next pool would
  // double-count (wallet + position) and could authorize exposure above the
  // allocation cap. Blocks all further entries for the rest of the cycle;
  // reset at the top wallet read every cycle. EXIT-origin failures do NOT set
  // it (a stale balance under-counts → gates tighten → the safe direction).
  let liveEntriesBlockedRestOfCycle = false;
  // Issue #170: per-cycle native-SOL budget for SOL-funded (autonomous
  // canary/live) entries. Read once at cycle start; each live ENTER commits
  // its estimated SOL cost and is refreshed from chain after every live
  // ENTER/EXIT attempt. When unknown (read failed), the gate skips entries
  // fail-closed — never commit SOL the engine cannot confirm exists.
  let entrySolBudgetLamports = 0n;
  let entrySolBudgetKnown = false;
  // Live NATIVE price the estimate keys off (0 = unknown → budget unknown →
  // entries skipped fail-closed). Set together with the budget at cycle start.
  let entryNativePriceUsd = 0;
  // SOL-funded entries (autonomous canary/live) buy pool-token deficits with
  // SOL swaps; plain live entries are USDC-funded and only need SOL for gas,
  // which the top-up mechanism handles per entry. The batch reserve gate
  // applies only to the SOL-funded mode (the issue #170 drain scenario).
  const solFundedEntryMode =
    config.autonomousTokenMode === "canary" || config.autonomousTokenMode === "live";
  const recordExecutionOutcome = (executed: boolean): void => {
    consecutiveExecutionFailures = executed ? 0 : consecutiveExecutionFailures + 1;
    if (!executed) executionFailuresThisCycle++;
  };
  let lastSnapshotPruneAt = 0;

  // F2: per-pool recent active-bin history (in-memory ring buffer; resets on restart)
  const binHistoryCap = Math.max(
    config.volatilityLookbackSnapshots,
    config.oorRecoveryLookbackCycles,
    2,
  );
  const binHistory = new Map<string, number[]>();
  const pushBinHistory = (poolAddress: string, activeBinId: number): void => {
    const arr = binHistory.get(poolAddress) ?? [];
    arr.push(activeBinId);
    while (arr.length > binHistoryCap) arr.shift();
    binHistory.set(poolAddress, arr);
  };

  // F6: paper-trading day counter — persisted in metadata table so it
  // survives restarts. Increments when the day boundary rolls over.
  const PAPER_DAYS_KEY = "paperTradingDaysAccumulated";
  const PAPER_DAYS_LAST_KEY = "paperTradingLastDayIso";
  const todayIso = (): string => new Date().toISOString().slice(0, 10);

  const tickPaperDays = Effect.gen(function* () {
    if (!config.paperTrading) return 0;
    const lastDay = yield* db
      .getMetadata(PAPER_DAYS_LAST_KEY)
      .pipe(Effect.orElseSucceed(() => null));
    const today = todayIso();
    if (lastDay === today) return 0;
    const stored = yield* db.getMetadata(PAPER_DAYS_KEY).pipe(Effect.orElseSucceed(() => "0"));
    const current = Number(stored) || 0;
    const next = current + 1;
    yield* db
      .setMetadataBatch([
        { key: PAPER_DAYS_KEY, value: String(next) },
        { key: PAPER_DAYS_LAST_KEY, value: today },
      ])
      .pipe(Effect.ignore);
    if (next % 7 === 0) {
      console.info(`[paper-validation] ${next} paper days accumulated`);
    }
    return next;
  });

  const readPaperDays = Effect.gen(function* () {
    const stored = yield* db.getMetadata(PAPER_DAYS_KEY).pipe(Effect.orElseSucceed(() => "0"));
    return Number(stored) || 0;
  });

  // ─── Threshold evolution state ────────────────────────────────────────
  const EVOLUTION_COUNT_KEY = "threshold_evolution_count";
  let evolvedThresholds: EvolvableThresholds = {
    minFeeIlRatio: config.minFeeIlRatio,
    volumeAuthThreshold: config.volumeAuthThreshold,
    minBinUtilization: config.minBinUtilization,
  };

  const loadEvolvedThresholds = Effect.gen(function* () {
    const stored = yield* db.getEvolvedThresholds().pipe(Effect.orElseSucceed(() => null));
    if (stored) {
      evolvedThresholds = stored;
    }
  });

  yield* loadEvolvedThresholds;

  const tryEvolveThresholds = Effect.gen(function* () {
    const countStr = yield* db
      .getMetadata(EVOLUTION_COUNT_KEY)
      .pipe(Effect.orElseSucceed(() => "0"));
    const count = Number(countStr) || 0;

    if (count < config.evolutionInterval) return;

    const outcomes = yield* db.getClosedPositionOutcomes(1000).pipe(Effect.orElseSucceed(() => []));

    const result = evolveThresholds(outcomes, evolvedThresholds, {
      maxChangePct: config.evolutionMaxChangePct,
      minOutcomes: config.evolutionInterval,
    });

    if (result.changed) {
      evolvedThresholds = result.thresholds;
      yield* db.saveEvolvedThresholds(result.thresholds).pipe(Effect.ignore);
      console.info("[threshold-evolution] Evolved thresholds", {
        minFeeIlRatio: result.thresholds.minFeeIlRatio.toFixed(3),
        volumeAuthThreshold: result.thresholds.volumeAuthThreshold.toFixed(3),
        minBinUtilization: result.thresholds.minBinUtilization.toFixed(3),
      });

      const newWeights = computeSignalWeights(outcomes, signalWeights, {
        windowDays: config.signalWeightWindowDays,
        minOutcomes: config.signalWeightMinOutcomes,
        boostFactor: config.signalWeightBoostFactor,
        decayFactor: config.signalWeightDecayFactor,
        weightFloor: config.signalWeightFloor,
        weightCeiling: config.signalWeightCeiling,
      });
      if (newWeights.updatedAt !== signalWeights.updatedAt) {
        signalWeights = newWeights;
        yield* db.saveSignalWeights(newWeights).pipe(Effect.ignore);
        console.info("[signal-weights] Recomputed weights", {
          feeIlRatio: newWeights.feeIlRatio.toFixed(3),
          volumeAuthenticity: newWeights.volumeAuthenticity.toFixed(3),
          binUtilization: newWeights.binUtilization.toFixed(3),
          tvlUsd: newWeights.tvlUsd.toFixed(3),
          tvlVelocity: newWeights.tvlVelocity.toFixed(3),
        });
      }
    }
    yield* db.setMetadata(EVOLUTION_COUNT_KEY, "0").pipe(Effect.ignore);
  });

  const incrementEvolutionCount = Effect.gen(function* () {
    const countStr = yield* db
      .getMetadata(EVOLUTION_COUNT_KEY)
      .pipe(Effect.orElseSucceed(() => "0"));
    const count = Number(countStr) || 0;
    yield* db.setMetadata(EVOLUTION_COUNT_KEY, String(count + 1)).pipe(Effect.ignore);
  });

  // ─── Signal weights state ─────────────────────────────────────────────
  const DEFAULT_SIGNAL_WEIGHTS: SignalWeights = {
    feeIlRatio: 1.0,
    volumeAuthenticity: 1.0,
    binUtilization: 1.0,
    tvlUsd: 1.0,
    tvlVelocity: 1.0,
    updatedAt: Date.now(),
  };
  let signalWeights: SignalWeights = DEFAULT_SIGNAL_WEIGHTS;

  const loadSignalWeights = Effect.gen(function* () {
    const stored = yield* db.getSignalWeights().pipe(Effect.orElseSucceed(() => null));
    if (stored) {
      signalWeights = stored;
    }
  });

  yield* loadSignalWeights;

  const prunePaperExitedPositions = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      if (config.paperTrading) return;
      const paperExited = yield* db.getPaperExitedPositions().pipe(Effect.orElseSucceed(() => []));
      if (paperExited.length > 0) {
        console.warn(
          `Found ${paperExited.length} paper-exited position(s) from a previous paper-trading run. ` +
            `If you entered these in live mode, the on-chain position is NOT closed by the paper exit — ` +
            `close it manually. The engine tracks these rows to prevent re-entering the same pool ` +
            `while the on-chain position is still open.`,
        );
        for (const pos of paperExited) {
          console.warn(`  Paper-exited: ${pos.poolAddress} (${pos.positionId})`);
          if (pos.positionPubKey) {
            trackedPositions.set(pos.positionId, pos);
          }
        }
        for (const pos of paperExited) {
          if (!pos.positionPubKey) {
            yield* persist(`deletePosition ${pos.positionId}`, db.deletePosition(pos.positionId));
          }
        }
      }

      for (const [positionId, pos] of trackedPositions) {
        if (!pos.positionPubKey) {
          trackedPositions.delete(positionId);
          yield* persist(`deletePosition ${positionId}`, db.deletePosition(positionId));
        }
      }
    });

  const loadPersistedCandidates = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      if (config.autonomousTokenMode === "off") return;
      const persistedCandidates = yield* db
        .listTokenCandidates(autonomousCandidateWallet, config.agentInstanceId)
        .pipe(Effect.orElseSucceed(() => []));
      for (const candidate of persistedCandidates) {
        autonomousCandidates.set(candidate.id, candidate);
        autonomousCandidatePools.add(candidate.poolAddress);
        autonomousCandidatePoolAddresses.add(candidate.poolAddress);
      }
    });

  const runStartupDiscovery = (): Effect.Effect<void, Error, never> =>
    Effect.gen(function* () {
      if (!shouldDiscoverPools(config) && config.enablePoolDiscovery) {
        logger.warn(
          "Live pool discovery is disabled; configure WATCHLIST_POOLS for approved pools.",
          {
            paperTrading: config.paperTrading,
          },
        );
      }
      if (shouldDiscoverPools(config) && config.autonomousTokenMode === "off") {
        const screened = yield* screener.screenPools().pipe(
          Effect.catch((err) => {
            if (
              err instanceof DiscoverPoolsError ||
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              (err as { _tag?: string })?._tag === "DiscoverPoolsError"
            ) {
              console.warn(
                "Pool discovery failed; falling back to watchlist-only mode:",
                err instanceof Error ? err.message : String(err),
              );
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              return Effect.succeed([] as ReadonlyArray<ScreenedPool>);
            }
            // Non-discovery error: let it propagate so the cycle fails loudly
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            // instead of silently masking bugs as an empty discovery result.
            return Effect.fail(err);
          }),
        );
        if (screened.length > 0) {
          console.info(`Discovered ${screened.length} candidate pools`);
          const top3 = screened.slice(0, 3);
          for (const pool of top3) {
            console.info(`  Candidate: ${pool.address} (fee/IL: ${pool.feeIlRatio.toFixed(2)})`);
            if (!poolsToScan.includes(pool.address)) {
              poolsToScan.push(pool.address);
            }
          }
        }
      }
    });

  const warnIfSupervisedWithoutToken = (): void => {
    if (
      config.agentiveMode &&
      config.agentProposalMode === "supervised" &&
      config.agentApprovalToken.length === 0
    ) {
      logger.warn(
        "Supervised proposal mode is enabled without AGENT_APPROVAL_TOKEN — /approve and MCP beam_approve_proposals will reject all approvals (fail-closed)",
      );
    }
  };

  yield* prunePaperExitedPositions();
  // ─── Pool discovery ────────────────────────────────────────────────────────

  let poolsToScan = [...config.watchlistPools];

  // Challenge fast lane: the Krystal-ranked harvest book (top-K pools by
  // measured yield-vs-drawdown score) is merged into the scan set so their
  // drawdown/yield gates run EVERY cycle (2-15s cadence), while the book
  // itself re-ranks on the slow universe cadence (5 min default).
  const harvestBookPools = new Set<string>();
  // Per-pool Krystal stats for the harvest book (rotation challengers need
  // fees/TVL/APR, not just book membership).
  const harvestBookStats = new Map<
    string,
    {
      readonly tvlUsd: number;
      readonly fees24hUsd: number;
      readonly apr: number;
      readonly drawdown24h: number | null;
      readonly priceVolatility: number | null;
    }
  >();
  // Fee-Truth rotation confirmations (rule 7/9): consecutive-observation
  // counts per exit|enter pair, persisted to rotation_state so a restart
  // cannot re-arm rotation on a single good cycle. Loaded once at boot,
  // flushed when dirty.
  const rotationConfirmations = new Map<string, number>();
  let rotationConfirmationsDirty = false;
  // First-seen time per pool — powers the launch-rug age gate
  // (CHALLENGE_MIN_POOL_AGE_MS excludes pools younger than 6h even at
  // extreme yield: the BROKERS profile, 32%/day yield AND -70% drawdown).
  const poolFirstSeenAt = new Map<string, number>();
  // Challenge safety (audit): all-time peak equity for the hard floor
  // (persisted in DB metadata) + per-pool loss cooldown blocking re-entry.
  let challengePeakEquityUsd = 0;
  const challengeLossCooldownUntil = new Map<string, number>();
  let lastHarvestBookRefreshAt = 0;
  // EVM token-risk (rule 4): honeypot/transfer-tax, owner-control and
  // upgradability probes for non-allowlisted legs. Created LAZILY on first
  // use (config.rpcUrl may be empty in tests/loop contexts — http("") would
  // throw at construction). Verdicts cached per token for the refresh window
  // (cleared when the harvest book refreshes); a "reject" verdict is a hard
  // safety rejection at the pool screen.
  let tokenRiskProber: ReturnType<typeof createTokenRiskProber> | null = null;
  const getTokenRiskProber = () => {
    if (tokenRiskProber === null && typeof config.rpcUrl === "string" && config.rpcUrl.length > 0) {
      tokenRiskProber = createTokenRiskProber(
        createPublicClient({ transport: http(config.rpcUrl) }),
        {
          enabled: true,
          maxTransferTaxPct: config.tokenRiskMaxTransferTaxPct ?? 5,
          allowlistedMints: new Set([...(config.stablecoinMints ?? []), WETH9.toLowerCase()]),
        },
      );
    }
    return tokenRiskProber;
  };
  const tokenRiskCache = new Map<string, TokenRiskVerdict>();

  // ─── Market-stress monitor (logging-only) ─────────────────────────────────
  // ORCA-inspired correlation-spectrum stress signal: mean pairwise hourly-
  // return correlation across the most-snapshotted pools, z-scored against a
  // trailing baseline persisted in metadata. Pure local math over
  // pool_snapshots (zero RPC). LOGGING-ONLY until its value is validated at
  // past blowup timestamps — it must never gate anything yet.
  const STRESS_META_KEY = "market_stress_baseline";
  const STRESS_WINDOW_HOURS = 48;
  const STRESS_UNIVERSE = 15;
  let lastStressAssessAt = 0;
  const assessMarketStressLoggingOnly = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const now = Date.now();
      if (now - lastStressAssessAt < 3_600_000) return; // hourly at most
      lastStressAssessAt = now;
      const sinceMs = now - 4 * 24 * 3_600_000;
      const pools = yield* db
        .getTopSnapshotPools(STRESS_UNIVERSE, sinceMs)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      if (pools.length < 3) return;
      const endMs = now;
      const startMs = now - (STRESS_WINDOW_HOURS + 2) * 3_600_000;
      const seriesByPool = new Map<string, ReadonlyArray<{ timestamp: number; price: number }>>();
      for (const pool of pools) {
        const snaps = yield* db
          .getSnapshots(pool, startMs, endMs)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<PoolSnapshot>));
        seriesByPool.set(
          pool,
          snaps.map((s) => ({ timestamp: s.timestamp, price: s.currentPrice })),
        );
      }
      const assessment = assessMarketStress(seriesByPool, now, STRESS_WINDOW_HOURS);
      if (assessment.meanCorrelation === null) {
        logger.debug("Market stress: insufficient overlapping data", {
          poolCount: assessment.poolCount,
        });
        return;
      }
      // Trailing baseline of prior assessments (oldest first), capped at 168.
      const baselineRaw = yield* db
        .getMetadata(STRESS_META_KEY)
        .pipe(Effect.orElseSucceed(() => null));
      const baseline: number[] = parseJsonOr(baselineRaw, []);
      const zScore = assessStressZScore(assessment.meanCorrelation, baseline);
      logger.info("Market stress assessed", {
        meanCorrelation: Number(assessment.meanCorrelation.toFixed(4)),
        zScore: zScore === null ? null : Number(zScore.toFixed(2)),
        pools: assessment.poolCount,
        hours: assessment.sampleCount,
        mode: "log-only",
      });
      baseline.push(assessment.meanCorrelation);
      while (baseline.length > 168) baseline.shift();
      yield* db.setMetadata(STRESS_META_KEY, JSON.stringify(baseline)).pipe(Effect.ignore);
    }).pipe(Effect.ignore);

  // ─── LVR edge estimator (logging-only) ────────────────────────────────────
  // Di Nosse & Lillo (arXiv 2606.23070) Eq.17 normalized: a v3 position's
  // LVR drag ≈ σ²/8 annualized vs its fee yield — enter-quality = feeYield
  // − σ²/8. All inputs local (pool_snapshots + the snapshots' own Krystal-
  // measured fees24h/tvl fields). LOGGING-ONLY: it must separate our past
  // winning entries from losing ones on recorded data before any gate use.
  const LVR_META_KEY = "lvr_edge_history";
  const LVR_WINDOW_HOURS = 72;
  const LVR_UNIVERSE = 15;
  let lastLvrAssessAt = 0;
  interface LvrEdgeResult {
    readonly pool: string;
    readonly edge: number;
    readonly feeYield: number;
    readonly vol: number;
  }

  type LvrHistoryEntry = { at: number; edge: number; feeYield: number; vol: number };

  const computeLvrPoolEdge = (
    pool: string,
    snaps: ReadonlyArray<PoolSnapshot>,
    now: number,
  ): LvrEdgeResult | null => {
    if (snaps.length === 0) return null;
    const { variance } = annualizedVarianceFromSnapshots(
      snaps.map((s) => ({ timestamp: s.timestamp, price: s.currentPrice })),
      now,
      LVR_WINDOW_HOURS,
    );
    if (variance === null) return null;
    const latest = snaps[snaps.length - 1]!;
    // Fee yield from the snapshot's own stats-source fields (Krystal when
    // present): trailing-24h fees over TVL, annualized.
    if (!(latest.tvlUsd > 0) || !(latest.fees24hUsd > 0)) return null;
    const annualizedFeeYield = (latest.fees24hUsd / latest.tvlUsd) * 365;
    const edge = estimateLvrEdge({ annualizedFeeYield, annualizedVariance: variance });
    return { pool, edge, feeYield: annualizedFeeYield, vol: variance };
  };

  const formatLvrEdgeSummary = (results: ReadonlyArray<LvrEdgeResult>) => ({
    mode: "log-only" as const,
    positive: results.filter((r) => r.edge > 0).length,
    total: results.length,
    best: {
      pool: results[0]?.pool.slice(0, 10),
      edge: Number((results[0]?.edge ?? 0).toFixed(4)),
      feeYield: Number((results[0]?.feeYield ?? 0).toFixed(4)),
      annVar: Number((results[0]?.vol ?? 0).toFixed(4)),
    },
    worst: {
      pool: results[results.length - 1]?.pool.slice(0, 10),
      edge: Number((results[results.length - 1]?.edge ?? 0).toFixed(4)),
      feeYield: Number((results[results.length - 1]?.feeYield ?? 0).toFixed(4)),
      annVar: Number((results[results.length - 1]?.vol ?? 0).toFixed(4)),
    },
  });

  const appendLvrHistory = (
    history: Record<string, LvrHistoryEntry[]>,
    results: ReadonlyArray<LvrEdgeResult>,
    now: number,
  ): void => {
    for (const r of results) {
      const list = history[r.pool] ?? [];
      list.push({ at: now, edge: r.edge, feeYield: r.feeYield, vol: r.vol });
      while (list.length > 120) list.shift();
      history[r.pool] = list;
    }
  };

  const assessLvrEdgeLoggingOnly = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const now = Date.now();
      if (now - lastLvrAssessAt < 6 * 3_600_000) return; // 6-hourly at most
      lastLvrAssessAt = now;
      const pools = yield* db
        .getTopSnapshotPools(LVR_UNIVERSE, now - 7 * 24 * 3_600_000)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      if (pools.length === 0) return;
      const results: LvrEdgeResult[] = [];
      for (const pool of pools) {
        const snaps = yield* db
          .getSnapshots(pool, now - (LVR_WINDOW_HOURS + 2) * 3_600_000, now)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<PoolSnapshot>));
        const poolEdge = computeLvrPoolEdge(pool, snaps, now);
        if (poolEdge === null) continue;
        results.push(poolEdge);
      }
      if (results.length === 0) return;
      results.sort((a, b) => b.edge - a.edge);
      logger.info("LVR edge assessed", formatLvrEdgeSummary(results));
      // Persist per-pool history for later validation against closed trades.
      const historyRaw = yield* db.getMetadata(LVR_META_KEY).pipe(Effect.orElseSucceed(() => null));
      const history: Record<string, LvrHistoryEntry[]> = parseJsonOr(historyRaw, {});
      appendLvrHistory(history, results, now);
      yield* db.setMetadata(LVR_META_KEY, JSON.stringify(history)).pipe(Effect.ignore);
    }).pipe(Effect.ignore);

  const refreshHarvestBook = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      if (config.challengeMode !== true) return;
      const now = Date.now();
      if (now - lastHarvestBookRefreshAt < (config.challengeUniverseRefreshMs ?? 300_000)) return;
      lastHarvestBookRefreshAt = now;
      const universe = yield* krystal.getUniverse();
      const ranked = [...universe.entries()]
        .map(([address, stats]) => {
          const score = challengePoolScore({
            address,
            tokenX: "",
            tokenY: "",
            tokenXSymbol: stats.token0Symbol,
            tokenYSymbol: stats.token1Symbol,
            tvlUsd: stats.tvlUsd,
            volume24hUsd: stats.volume24hUsd,
            fees24hUsd: stats.feeUsd24h,
            apr: stats.apr,
            activeBinId: 0,
            binStep: 0,
            currentPrice: 0,
            timestamp: Date.now(),
            statsSource: "krystal",
            drawdown24h: stats.drawdown24h,
            priceVolatility: stats.priceVolatility,
          });
          return { address, score: score.score, tier: score.tier };
        })
        // Score floor, config-driven: the hardcoded tier "none" gate
        // (score < 4) excluded every liquid native pool on Robinhood Chain —
        // the chain's live native-paired pools have real but modest yield,
        // while the score≥4 shells are dead (zero on-chain liquidity, stale
        // measured fees). CHALLENGE_MIN_SCORE lowers the floor for the
        // canary; the ENTER gate still requires liquidity + funding +
        // measured-fee authenticity, so a lower floor widens the net without
        // weakening the per-pool gates. Default 4 = legacy tier behavior.
        .filter((entry) => entry.score >= (config.challengeMinScore ?? 4))
        // With LIVE_ENTRY_NATIVE_LEG_ONLY the wallet can only fund native/WETH
        // pools, so pre-filter the BOOK (not just the ENTER gate) to
        // native-paired entries — otherwise the top-K is dominated by
        // TOKEN/USDG pairs and the agent sits idle even when fundable pools
        // exist lower in the ranking. Address-based: Krystal symbols on this
        // chain are unreliable ("TOKEN"/"TOKEN"), but the stats carry
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        // normalized leg addresses (0xeeee native → address(0), WETH as its
        // contract). The on-chain ENTER gate remains the final authority.
        .filter((entry) => {
          if (!(config.liveEntryNativeLegOnly === true && !config.paperTrading)) return true;
          const stats = universe.get(entry.address);
          if (stats === undefined) return false;
          const nativeLike = (m: string): boolean =>
            m.toLowerCase() === NATIVE_MINT.toLowerCase() ||
            m.toLowerCase() === WETH9.toLowerCase();
          return nativeLike(stats.token0Address) || nativeLike(stats.token1Address);
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, config.challengeBookSize ?? 10);
      harvestBookPools.clear();
      harvestBookStats.clear();
      for (const entry of ranked) {
        // Normalize to lowercase: Krystal may return checksummed/mixed-case
        // addresses, but the eval loop compares pool addresses lowercase
        // (getAddress().toLowerCase()). Without normalization every book pool
        // would be "unmanaged" and no live ENTER would fire.
        harvestBookPools.add(entry.address.toLowerCase());
        const stats = universe.get(entry.address);
        if (stats) {
          harvestBookStats.set(entry.address.toLowerCase(), {
            tvlUsd: stats.tvlUsd,
            fees24hUsd: stats.feeUsd24h,
            apr: stats.apr,
            drawdown24h: stats.drawdown24h,
            priceVolatility: stats.priceVolatility,
          });
        }
      }
      tokenRiskCache.clear();
      logger.info("Harvest book refreshed", {
        size: harvestBookPools.size,
        top: ranked
          .slice(0, 3)
          .map((r) => ({ pool: r.address.slice(0, 10), score: r.score.toFixed(1) })),
      });
    });

  const autonomousCandidateWallet = executionWalletAddress ?? "paper";
  const autonomousCandidates = new Map<string, TokenCandidateRecord>();
  const autonomousCandidatePools = new Set<string>();
  // Fallen-angel candidates (Wave 19): pools that cleared the fallen-angel
  // gate (RugCheck security + GeckoTerminal drawdown/vol). Opt-in, inert when
  // FALLEN_ANGEL_ENABLED is off. `fallenAngelSignals` carries the per-pool
  // qualification so the ENTER gate can re-confirm without re-fetching.
  const fallenAngelCandidatePools = new Set<string>();
  const fallenAngelSignals = new Map<
    string,
    { readonly assetMint: string; readonly drawdownPct: number }
  >();
  const autonomousCandidatePoolAddresses = new Set<string>();

  yield* loadPersistedCandidates();
  yield* runStartupDiscovery();
  const approvedPoolAddresses = [...poolsToScan];
  let unresolvedPoolAddresses = new Set<string>();
  // Pools whose atomic rebalance failed mid-execution — re-read on-chain
  // state at the next cycle's reconcile before deciding again.
  const reconcileRequestedPools = new Set<string>();
  // Pools already warned about an unpriced EXIT this session, so the warning
  // + memory entry fire once per pool instead of every cycle.
  const unpricedExitWarnedPools = new Set<string>();
  // Paper notional-fee accrual clock: positionId → last accrual timestamp.
  // Session-local (no schema change) so a restart re-establishes the first
  // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
  // cycle as the baseline; downtime catch-up is capped at 2× scan interval.
  const paperFeeAccrualAt = new Map<string, number>();
  // Trailing-stop phantom-EXIT guard (#153): consecutive cycles the drawdown
  // has breached the stop. EXIT fires only after the breach persists for
  // TRAILING_STOP_CONFIRM_CYCLES cycles, so a single noisy snapshot read
  // (unstable tracked-peak / value) cannot trigger EXIT churn. Session-local.
  const trailingStopBreachCount = new Map<string, number>();
  // Hard stop-loss phantom-EXIT guard: the entry-based stop-loss (in-range
  // capital floor) shares the trailing stop's #153 confirm-cycles debounce so
  // a single noisy snapshot read cannot churn a position out. Session-local.
  const stopLossBreachCount = new Map<string, number>();

  // Frozen-feed detector, per position: the last distinct mark and how many
  // consecutive cycles it has not moved. A dead price feed marks a position at
  // a constant value, so the stop-loss never sees a drawdown and the position
  // rides to zero unmanaged. Measured on the live books: trades whose feed
  // produced <=3 distinct prices over the whole hold averaged -$10.08, versus
  // -$3.37 for live feeds. Zero positions are exempt (launch-rug floor).
  const frozenMarkState = new Map<string, { lastMark: number; cycles: number }>();
  const FROZEN_MARK_MAX_CYCLES = 10;

  // ─── Market-scan state (universe-driven trading, no manual watchlist) ────
  // The ranked universe snapshot from the last gate refresh, the addresses of
  // the top-K pools actively scanned this cycle, and the last refresh time.
  // When MARKET_SCAN_ENABLED, the watchlist is an OPTIONAL overlay: the
  // active set is rebuilt each cycle from these + eligible candidates + held
  // positions (exits must never stall).
  let marketRankedPools: ReadonlyArray<MarketPoolRank> = [];
  let lastMarketRefreshAt = 0;
  const marketScanPools = new Set<string>();

  // Rebuild the active scan set: the approved (watchlist) snapshot, the
  // market-scan top-K (ranked by the freshest gate), eligible autonomous
  // candidates and fallen-angel candidates. Called after every reconcile AND
  // right after the market universe refresh so a fresh gate is never blocked
  // by a stale set.
  const rebuildPoolsToScan = (): void => {
    poolsToScan = [...approvedPoolAddresses];
    for (const poolAddress of marketScanPools) {
      if (!poolsToScan.includes(poolAddress)) poolsToScan.push(poolAddress);
    }
    for (const poolAddress of autonomousCandidatePools) {
      if (!poolsToScan.includes(poolAddress)) poolsToScan.push(poolAddress);
    }
    for (const poolAddress of fallenAngelCandidatePools) {
      if (!poolsToScan.includes(poolAddress)) poolsToScan.push(poolAddress);
    }
    for (const poolAddress of harvestBookPools) {
      if (!poolsToScan.includes(poolAddress)) poolsToScan.push(poolAddress);
    }
    // Held positions must never drop out of the scan set — exits / time-stops
    // stall if market-scan rebuild only keeps the ranked top-K.
    for (const pos of trackedPositions.values()) {
      if (pos.paperExitedAt != null || pos.closedAt != null) continue;
      if (!poolsToScan.includes(pos.poolAddress)) poolsToScan.push(pos.poolAddress);
    }
  };
  const refreshPoolsToScan = (reconcileResult: PositionReconcileResult) => {
    unresolvedPoolAddresses = new Set(reconcileResult.unresolvedPoolAddresses);
    rebuildPoolsToScan();
    if (!reconcileResult.succeeded) {
      return;
    }
    // Held pools stay scanned even if they left the watchlist — positions are
    // managed to exit. Iterate values: several positions can share a pool.
    for (const pos of trackedPositions.values()) {
      if (!poolsToScan.includes(pos.poolAddress)) {
        poolsToScan.push(pos.poolAddress);
      }
    }
    // Orphan positions adopted on unwatched pools join the scan set so their
    // exit/fee gates actually run (safety audit).
    for (const poolAddress of reconcileResult.adoptedPoolAddresses) {
      if (!poolsToScan.includes(poolAddress)) {
        poolsToScan.push(poolAddress);
      }
    }
  };

  const loadScreenedPools = (
    scanOrdinal: number,
  ): Effect.Effect<ReadonlyArray<ScreenedPool>, never, never> =>
    Effect.gen(function* () {
      if (config.marketScanEnabled === true && marketRankedPools.length > 0) {
        return marketRankedPools.slice(0, config.candidateScanLimit).map((rank) => ({
          address: rank.pool.address,
          tvlUsd: rank.pool.tvlUsd,
          volume24hUsd: rank.pool.volume24hUsd,
          fees24hUsd: rank.pool.fees24hUsd,
          apr: rank.pool.apr,
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          // Same convention as the screener: annualized fee/TVL.
          feeIlRatio: rank.feeAprPct / 100,
          volumeAuth: 1,
          binUtilization: 0,
          tokenX: rank.pool.tokenX,
          tokenY: rank.pool.tokenY,
          ...(rank.pool.createdAtMs === undefined ? {} : { createdAtMs: rank.pool.createdAtMs }),
        }));
      }
      return yield* screener.screenPools(scanOrdinal).pipe(
        Effect.catch((error) => {
          logger.warn("Autonomous candidate discovery failed", {
            error: String(error),
          });
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          return Effect.succeed([] as ReadonlyArray<ScreenedPool>);
        }),
      );
    });

  const resolveRouteAvailableMints = (
    mints: ReadonlyArray<string>,
    priceEvidence: ReadonlyArray<TokenPriceEvidence>,
  ): Effect.Effect<Set<string>, never, never> =>
    Effect.gen(function* () {
      const routeAvailableMints = new Set<string>();
      if (adapter.quoteSwap === undefined) return routeAvailableMints;
      const quoteSwap = adapter.quoteSwap;
      const nonSolMints = mints.filter((mint) => mint !== NATIVE_MINT);
      const prices = yield* adapter
        .getTokenPrices([NATIVE_MINT], { useFallback: false })
        .pipe(Effect.orElseSucceed((): Record<string, number> => ({})));
      const nativePrice = prices[NATIVE_MINT] ?? 0;
      const tokenPrices = new Map(
        priceEvidence.map((evidence) => [evidence.mint, evidence.priceUsd]),
      );
      const decimalsByMint = new Map<string, number>();
      for (const mint of nonSolMints) {
        const decimals = yield* adapter
          .getTokenDecimals(mint)
          .pipe(Effect.orElseSucceed(() => null));
        if (decimals !== null) decimalsByMint.set(mint, decimals);
      }
      const routeProbes = nonSolMints.map((mint) => {
        const tokenPrice = tokenPrices.get(mint) ?? 0;
        const decimals = decimalsByMint.get(mint);
        const solAtomic = routeProbeAmountAtomic(nativePrice, 9);
        const tokenAtomic =
          decimals === undefined ? 0n : routeProbeAmountAtomic(tokenPrice, decimals);
        if (solAtomic === 0n || tokenAtomic === 0n) return Effect.succeed(false);
        return Effect.all(
          [
            quoteSwap({
              inputMint: NATIVE_MINT,
              outputMint: mint,
              amountAtomic: solAtomic,
              slippageBps: config.maxSwapSlippageBps,
            }).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
            quoteSwap({
              inputMint: mint,
              outputMint: NATIVE_MINT,
              amountAtomic: tokenAtomic,
              slippageBps: config.maxSwapSlippageBps,
            }).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
          ],
          { concurrency: 4 },
        ).pipe(Effect.map(([solToToken, tokenToSol]) => solToToken && tokenToSol));
      });
      const routeAvailableResults = yield* Effect.all(routeProbes, { concurrency: 4 });
      for (let i = 0; i < nonSolMints.length; i++) {
        const mint = nonSolMints[i];
        if (mint && routeAvailableResults[i]) routeAvailableMints.add(mint);
      }
      return routeAvailableMints;
    });

  const refreshAutonomousCandidates = (scanOrdinal: number): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      if (config.autonomousTokenMode === "off") return;
      // Market-scan mode replaces the rotating single-page discovery with the
      // ranked universe snapshot (refreshed on MARKET_SCAN_REFRESH_INTERVAL_MS),
      // so candidates always mirror the freshest gate — no manual whitelist.
      const screened = yield* loadScreenedPools(scanOrdinal);
      const now = Date.now();
      for (const candidate of autonomousCandidates.values()) {
        if (candidate.state === "cooling_down" && candidate.cooldownUntil !== null) {
          const advancedCandidate = transitionCandidate(
            candidate,
            { kind: "cooldown_elapsed", occurredAt: now },
            {
              minHealthyScans: config.candidateMinHealthyScans,
              minObservationMs: config.candidateMinObservationMs,
            },
          );
          if (advancedCandidate !== candidate) {
            autonomousCandidates.set(advancedCandidate.id, advancedCandidate);
            yield* db.saveTokenCandidate(advancedCandidate).pipe(Effect.ignore);
          }
          continue;
        }
        // An `entered` candidate whose position is gone (external close,
        // liquidation, a reconcile delete) has no lifecycle event to advance
        // it: `recordScan` keeps `entered`, so its pool drops out of
        // autonomousCandidatePools for the rest of the process lifetime. Start
        // the ordinary post-exit cooldown so entry eligibility returns.
        if (
          candidate.state === "entered" &&
          positionsForPool(trackedPositions, candidate.poolAddress).length === 0
        ) {
          const goneEvent = positionGoneEvent(candidate, now, config.oorCooldownMs);
          if (goneEvent !== null) {
            const coolingCandidate = transitionCandidate(
              candidate,
              goneEvent,
              {
                minHealthyScans: config.candidateMinHealthyScans,
                minObservationMs: config.candidateMinObservationMs,
              },
            );
            autonomousCandidates.set(coolingCandidate.id, coolingCandidate);
            yield* db.saveTokenCandidate(coolingCandidate).pipe(Effect.ignore);
          }
        }
      }
      const candidatePools = screened
        .filter(
          (pool) =>
            config.candidateMinPoolAgeMs <= 0 ||
            (pool.createdAtMs !== undefined &&
              now - pool.createdAtMs >= config.candidateMinPoolAgeMs),
        )
        .slice(0, config.candidateScanLimit);
      const mints = [...new Set(candidatePools.flatMap((pool) => [pool.tokenX, pool.tokenY]))];
      const priceEvidence =
        adapter.getTokenPriceEvidence === undefined
          ? []
          : yield* adapter.getTokenPriceEvidence(mints).pipe(Effect.orElseSucceed(() => []));
      const routeAvailableMints = yield* resolveRouteAvailableMints(mints, priceEvidence);
      const advanced = advanceScreenedCandidates({
        walletAddress: autonomousCandidateWallet,
        agentInstanceId: config.agentInstanceId,
        screenedPools: candidatePools,
        existingCandidates: Array.from(autonomousCandidates.values()),
        priceEvidence,
        routeAvailableMints,
        now: Date.now(),
        policy: {
          minHealthyScans: config.candidateMinHealthyScans,
          minObservationMs: config.candidateMinObservationMs,
        },
        maxMarketDataAgeMs: config.maxMarketDataAgeMs,
      });
      for (const candidate of advanced.updatedCandidates) {
        autonomousCandidatePoolAddresses.add(candidate.poolAddress);
        yield* db.saveTokenCandidate(candidate).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              autonomousCandidates.set(candidate.id, candidate);
            }),
          ),
          Effect.catch((error) =>
            Effect.sync(() => {
              logger.warn("Autonomous candidate persistence failed", {
                candidate: candidate.id,
                error: String(error),
              });
            }),
          ),
        );
      }
      autonomousCandidatePools.clear();
      for (const poolAddress of advanced.eligiblePoolAddresses) {
        autonomousCandidatePools.add(poolAddress);
        if (!poolsToScan.includes(poolAddress)) poolsToScan.push(poolAddress);
      }
    });

  // Fallen-angel discovery refresh (Wave 19). Opt-in via FALLEN_ANGEL_ENABLED.
  // Re-runs the gate each cycle over a fresh discovery page (any TVL above
  // fallenAngelMinTvlUsd) and feeds qualified pools into poolsToScan. RugCheck
  // reports are cached per mint for the process lifetime so repeat pages do
  // not re-fetch; the gecko OHLCV fetch is shared with the main stats path and
  // bounded by the discovery page size.
  const refreshFallenAngelCandidates = (scanOrdinal: number): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      if (config.fallenAngelEnabled !== true || !shouldDiscoverPools(config)) return;
      const discovered = yield* adapter
        .discoverPools(scanOrdinal)
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<DiscoveredPool>));
      if (discovered.length === 0) return;

      const rugcheckCache = new Map<string, RugCheckReport | null>();
      const fetchSignals = async (pool: {
        readonly address: string;
        readonly tokenX: string;
        readonly tokenY: string;
      }) => {
        // Single-sourced asset-leg resolution (same helper the gate uses), so
        // the RugCheck report is fetched for the exact mint the gate evaluates.
        const assetMint = identifyAssetMint(
          pool.tokenX,
          pool.tokenY,
          config.stablecoinMints,
          NATIVE_MINT,
        );
        const ohlcv: GeckoOhlcvSignals | null = await getGeckoPoolOhlcv(pool.address);
        let rugcheck: RugCheckReport | null = null;
        if (assetMint) {
          if (!rugcheckCache.has(assetMint)) {
            rugcheckCache.set(assetMint, await getRugCheckReport(assetMint));
          }
          rugcheck = rugcheckCache.get(assetMint) ?? null;
        }
        return { ohlcv, rugcheck };
      };

      const result = yield* Effect.promise(() =>
        evaluateFallenAngelDiscovery(
          discovered.filter(
            (p) => Number.isFinite(p.tvlUsd) && p.tvlUsd >= (config.fallenAngelMinTvlUsd ?? 0),
          ),
          {
            minTvlUsd: config.fallenAngelMinTvlUsd ?? 0,
            minDrawdownPct: config.fallenAngelMinDrawdownPct ?? 0.6,
            maxDrawdownPct: config.fallenAngelMaxDrawdownPct ?? 0.95,
            volBaselineMin: config.fallenAngelVolBaselineMin ?? 0.02,
            volBaselineMax: config.fallenAngelVolBaselineMax ?? 0.35,
            maxRugcheckScore: config.fallenAngelMaxRugcheckScore ?? 60,
            minHolders: config.fallenAngelMinHolders ?? 300,
            maxTop10HolderPct: config.fallenAngelMaxTop10HolderPct ?? 0.5,
          },
          config.stablecoinMints,
          NATIVE_MINT,
          fetchSignals,
        ),
      );

      fallenAngelCandidatePools.clear();
      fallenAngelSignals.clear();
      for (const qualified of result.qualified) {
        fallenAngelCandidatePools.add(qualified.poolAddress);
        fallenAngelSignals.set(qualified.poolAddress, {
          assetMint: qualified.assetMint,
          drawdownPct: qualified.drawdownPct,
        });
        if (!poolsToScan.includes(qualified.poolAddress)) {
          poolsToScan.push(qualified.poolAddress);
        }
      }
      if (result.qualified.length > 0) {
        logger.info(`Fallen-angel discovery: ${result.qualified.length} qualified pool(s)`, {
          pools: result.qualified.map((q) => q.poolAddress),
        });
      }
      for (const rejected of result.rejected.slice(0, 5)) {
        logger.debug("Fallen-angel candidate rejected", {
          pool: rejected.poolAddress,
          reasons: rejected.reasons,
        });
      }
    });

  const initialReconcileResult = yield* reconcilePositions(adapter, db, memory, trackedPositions, [
    ...new Set([...approvedPoolAddresses, ...marketScanPools, ...autonomousCandidatePools]),
  ]);
  refreshPoolsToScan(initialReconcileResult);

  // Seed the agent state snapshot with current positions before exposing the
  // HTTP/MCP interfaces, so /propose can accept proposals for held pools
  // immediately after startup (not just after the first scan cycle).
  yield* agentState
    .updateSnapshot({ positions: buildPositionSnapshots(trackedPositions.values()) })
    .pipe(Effect.ignore);

  // Start agent-facing servers (MCP and HTTP fallback)
  yield* mcpServer.start().pipe(Effect.ignore);
  yield* httpStatusServer.start().pipe(Effect.ignore);

  warnIfSupervisedWithoutToken();

  // ─── Agent state snapshot ──────────────────────────────────────────────────

  const refreshAgentState = (): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      const snapshot = yield* agentState
        .getSnapshot()
        .pipe(Effect.orElseSucceed(() => initialSnapshot));
      const positions = buildPositionSnapshots(trackedPositions.values());
      const positionsValueUsd = positions.reduce((sum, p) => sum + p.currentValueUsd, 0);
      const unrealizedPnlUsd = positions.reduce(
        (sum, p) => sum + (p.currentValueUsd - p.depositedUsd),
        0,
      );
      const recentDecisions = yield* audit
        .getRecentDecisions(20)
        .pipe(Effect.orElseSucceed(() => []));

      const now = Date.now();
      let badProposalBackoffUntil: number | null = null;
      for (const backoff of proposalBackoff.values()) {
        if (isProposalBackoffActive(backoff, now)) {
          if (
            badProposalBackoffUntil === null ||
            backoff.nextProposalAt > badProposalBackoffUntil
          ) {
            badProposalBackoffUntil = backoff.nextProposalAt;
          }
        }
      }

      yield* agentState.updateSnapshot({
        scanCount,
        lastCycleAt: now,
        portfolio: {
          totalValueUsd: lastWalletBalanceUsd + positionsValueUsd,
          unrealizedPnlUsd,
          realizedPnlUsd: 0,
          openPositions: trackedPositions.size,
          maxPositions: config.maxOpenPositions,
          walletBalanceUsd: lastWalletBalanceUsd,
        },
        positions,
        recentDecisions: recentDecisions.map((d) => ({
          timestamp: d.timestamp,
          cycleId: d.cycleId,
          poolAddress: d.poolAddress,
          action: d.action,
          confidence: d.confidence,
          reasoning: d.reasoning,
          executed: d.executed,
        })),
        agentPolicy: {
          mode: config.agentProposalMode,
          proposalsQueued: snapshot.pendingProposals.length,
          lastProposalAt: snapshot.agentPolicy.lastProposalAt,
          badProposalBackoffUntil,
          circuitBreakerOpen: Array.from(proposalCircuitBreakers.values()).some((breaker) =>
            breaker.isOpen(now),
          ),
          hardCaps: {
            maxPositionSizePct: config.agentProposalMaxPositionSizePct,
            maxRebalanceRangeBins: config.maxRebalanceRangeBins,
            minProposalConfidence: config.agentProposalMinConfidence,
            proposalStaleMs: config.agentProposalStaleMs,
          },
        },
      });
    });

  interface IdleRedeployContext {
    readonly idleCapitalUsd: number;
    readonly portfolioValueUsd: number;
    readonly recentPnlUsd: number;
    readonly openPositions: ReadonlyArray<Position>;
  }

  const resolveIdleRedeployContext = (
    candidateCount: number,
  ): Effect.Effect<IdleRedeployContext | null, never, never> =>
    Effect.gen(function* () {
      // Idle capital: live = USDC wallet holdings at par (the adapter read
      // shares the balance cache — no extra RPC); paper = the portfolio seed
      // minus deployed value. A failed live holdings read degrades to "no
      // idle detected" (fail-open — the cycle never fails and never deploys
      // on stale data).
      const deployedUsd = Array.from(trackedPositions.values()).reduce(
        (sum, pos) => sum + pos.currentValueUsd,
        0,
      );
      let idleCapitalUsd: number;
      if (config.paperTrading || !adapter.hasWallet()) {
        idleCapitalUsd = Math.max(config.paperPortfolioUsd - deployedUsd, 0);
      } else {
        const holdings = yield* adapter.getWalletHoldings().pipe(
          Effect.catch((err) => {
            idleRedeployLogger.warn(
              "Wallet holdings read failed — idle redeploy skipped this cycle",
              { error: String(err) },
            );
            return Effect.succeed(
              new Map<string, { readonly amountAtomic: bigint; readonly decimals: number }>(),
            );
          }),
        );
        const usdcHolding =
          holdings.get(STABLECOIN_MINT.toLowerCase()) ?? holdings.get(STABLECOIN_MINT);
        idleCapitalUsd =
          usdcHolding === undefined
            ? 0
            : Number(usdcHolding.amountAtomic) / 10 ** usdcHolding.decimals;
      }

      if (idleCapitalUsd <= config.idleRedeployThresholdUsd) {
        idleRedeployLogger.debug("Idle capital below redeploy threshold", {
          idleCapitalUsd,
          thresholdUsd: config.idleRedeployThresholdUsd,
          candidates: candidateCount,
        });
        return null;
      }

      // Fresh portfolio context — positions moved during the pools loop, so
      // the gates measure current state, not the cycle-top capture.
      const openPositions = Array.from(trackedPositions.values()).map(toRiskPosition);
      // Follow-up 3655288389: in paper mode (and walletless live) the paper seed
      // IS the modeled total portfolio — paper never decrements the wallet when
      // capital deploys (see AGENTS.md §wallet-balance), so `lastWalletBalanceUsd
      // === config.paperPortfolioUsd` is a STATIC seed. Adding deployed positions
      // onto it double-counts: a $10k seed with $3k deployed would evaluate as
      // $13k, growing a 40% cap to 52% of the real paper portfolio. Use the seed
      // itself — consistent with the idleCapitalUsd calc above, which treats the
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // seed as the total (seed − deployed). Live keeps wallet + positions
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // (the wallet read genuinely shrinks as capital deploys).
      const portfolioValueUsd =
        config.paperTrading || !adapter.hasWallet()
          ? config.paperPortfolioUsd
          : lastWalletBalanceUsd + openPositions.reduce((sum, pos) => sum + pos.currentValueUsd, 0);
      const recentPnlUsd = openPositions.reduce((sum, pos) => sum + pos.unrealizedPnlUsd, 0);
      return { idleCapitalUsd, portfolioValueUsd, recentPnlUsd, openPositions };
    });

  type RedeployGate =
    | { readonly outcome: "skip" }
    | { readonly outcome: "abort" }
    | { readonly outcome: "proceed"; readonly decision: AgentDecision };

  const recordRedeploySkipFor =
    (candidate: IdleRedeployCandidate, cycleId: string) =>
    (reasoning: string, riskReason: string) =>
      audit
        .recordDecision({
          timestamp: Date.now(),
          cycleId,
          poolAddress: candidate.poolAddress,
          action: "ENTER",
          confidence: 0,
          reasoning,
          metrics: candidate.metrics,
          riskResult: { approved: false, reason: riskReason },
          executed: false,
          paperTrading: config.paperTrading,
        })
        .pipe(Effect.ignore);

  const gateRedeployCandidate = (
    candidate: IdleRedeployCandidate,
    ctx: IdleRedeployContext,
    cycleId: string,
    executedExitPools: ReadonlySet<string>,
  ): Effect.Effect<RedeployGate, never, never> =>
    Effect.gen(function* () {
      const recordRedeploySkip = recordRedeploySkipFor(candidate, cycleId);
      // Follow-up 3655404926: a pool whose EXIT actually executed earlier THIS
      // cycle (raw deterministic OR an agent overlay that flipped HOLD→EXIT and
      // executed it after this candidate was captured) may NOT re-enter in the
      // same cycle — the no-exit-and-reenter invariant (AGENTS.md §multiple-
      // positions). The fresh position-count gates alone miss it: the exit freed
      // the slot, so the count re-check passes. Exclude by executed-exit pool.
      if (executedExitPools.has(candidate.poolAddress)) {
        yield* audit
          .recordDecision({
            timestamp: Date.now(),
            cycleId,
            poolAddress: candidate.poolAddress,
            action: "ENTER",
            confidence: 0,
            reasoning:
              "[idle-redeploy] skipped — an EXIT executed on this pool earlier this cycle (no exit-and-reenter)",
            metrics: candidate.metrics,
            riskResult: {
              approved: false,
              reason: "[idle-redeploy] pool exited earlier this cycle",
            },
            executed: false,
            paperTrading: config.paperTrading,
          })
          .pipe(Effect.ignore);
        return { outcome: "skip" };
      }
      // P2 (3654054425, entry backoff): if this pool's normal ENTER failed with
      // an insufficient-token-balance error earlier THIS cycle (or earlier),
      // entryFailureBackoff was armed. Retrying the redeploy at the larger
      // widened size would repeat a known-doomed entry and amplify RPC/tx work.
      // Honor the SAME active-backoff predicate the normal ENTER gate uses
      // (evaluatePool's `[entry-backoff]` block) — an active entry backoff on
      // THIS candidate skips it and the walk continues to the next candidate.
      const redeployEntryBackoff = entryFailureBackoff.get(candidate.poolAddress);
      if (redeployEntryBackoff && redeployEntryBackoff.nextAttemptAt > Date.now()) {
        yield* recordRedeploySkip(
          `[idle-redeploy] skipped — entry backoff active (insufficient token balance; retry in ${Math.ceil((redeployEntryBackoff.nextAttemptAt - Date.now()) / 60_000)} minutes)`,
          "[idle-redeploy] entry-failure backoff active",
        );
        return { outcome: "skip" };
      }
      // The pass never pushes past the hard open-position cap; the same count
      // is re-checked against fresh state by allocation below and by risk
      // gate 6 at execution.
      const ownBook = ownBookPositionCounts(
        trackedPositions,
        candidate.poolAddress,
        config.paperTrading,
      );
      if (ownBook.open >= config.maxOpenPositions) {
        yield* recordRedeploySkip(
          `[idle-redeploy] skipped — max open positions reached (${ownBook.open}/${config.maxOpenPositions})`,
          `[idle-redeploy] max open positions reached (${ownBook.open}/${config.maxOpenPositions})`,
        );
        return { outcome: "abort" };
      }
      // Wider size: half the idle capital, bounded by the per-pool allocation
      // share of the portfolio AND the configured idle ceiling.
      // evaluatePerPoolAllocation shrinks it to the pool's real remaining
      // headroom and risk gate 6 caps it again before execution.
      const proposedSizeUsd = computeIdleRedeploySizeUsd({
        idleCapitalUsd: ctx.idleCapitalUsd,
        portfolioValueUsd: ctx.portfolioValueUsd,
        maxPerPoolAllocationPct: config.maxPerPoolAllocationPct,
        maxSizeUsd: config.idleRedeployMaxSizeUsd,
      });
      if (proposedSizeUsd < ENTRY_SIZE_FLOOR_USD) {
        yield* recordRedeploySkip(
          `[idle-redeploy] skipped — widened size $${proposedSizeUsd.toFixed(2)} below $${ENTRY_SIZE_FLOOR_USD} floor`,
          "[idle-redeploy] proposed size below entry floor",
        );
        return { outcome: "abort" };
      }
      const allocation: PerPoolAllocationResult = evaluatePerPoolAllocation({
        proposedDepositUsd: proposedSizeUsd,
        portfolioValueUsd: ctx.portfolioValueUsd,
        openPositions: ctx.openPositions,
        maxPerPoolAllocationPct: config.maxPerPoolAllocationPct,
        maxOpenPositions: config.maxOpenPositions,
        poolAddress: candidate.poolAddress,
        maxPositionsPerPool: config.maxPositionsPerPool,
        poolTvlUsd: candidate.pool?.tvlUsd,
        countedOpenPositions: ownBook.open,
        countedPoolPositions: ownBook.pool,
        ...(config.challengePoolShareCapPct !== undefined
          ? { challengePoolShareCapPct: config.challengePoolShareCapPct }
          : {}),
      });
      if (!allocation.approved) {
        idleRedeployLogger.info("Idle redeploy capped by allocation", {
          pool: candidate.poolAddress,
          reason: allocation.reason,
        });
        yield* recordRedeploySkip(
          `[idle-redeploy] capped — ${allocation.reason}`,
          `[idle-redeploy] ${allocation.reason}`,
        );
        return { outcome: "skip" };
      }
      const decision: AgentDecision = {
        action: "ENTER",
        poolAddress: candidate.poolAddress,
        // P2 (3654054423) + follow-up 3655288403: a modeled fee/IL ratio
        // (gecko, feeIlRatioKnown=false) gets NO fee vote; when fee/IL is
        // unknown confidence is derived from the signals that ARE known
        // (measured volume authenticity + on-chain bin utilization) instead of a
        // flat fail-closed constant — see computeIdleRedeployConfidence.
        confidence: computeIdleRedeployConfidence({
          feeIlRatio: candidate.feeIlRatio,
          feeIlRatioKnown: candidate.metrics.feeIlRatioKnown,
          volumeAuthenticity: candidate.metrics.volumeAuthenticity,
          volumeAuthenticityKnown: candidate.metrics.volumeAuthenticityKnown,
          binUtilization: candidate.metrics.binUtilization,
          binUtilizationKnown: candidate.metrics.binUtilizationKnown,
        }),
        reasoning: `[idle-redeploy] Deploying $${ctx.idleCapitalUsd.toFixed(0)} idle capital — Fee/IL ${candidate.feeIlRatio.toFixed(2)}, score ${candidate.entryScore.toFixed(3)}, TVL $${candidate.pool.tvlUsd.toFixed(0)}`,
        positionSizeUsd: allocation.adjustedDepositUsd,
      };
      return { outcome: "proceed", decision };
    });

  interface RedeployOverlayState {
    readonly appliedProposalId: string | undefined;
    readonly preApplyDecision: AgentDecision | undefined;
    readonly appliedAgentProposal: boolean;
    readonly proposalValidated: boolean;
  }

  const emptyRedeployOverlay: RedeployOverlayState = {
    appliedProposalId: undefined,
    preApplyDecision: undefined,
    appliedAgentProposal: false,
    proposalValidated: false,
  };

  type RedeployOverlay =
    | { readonly skipped: true }
    | {
        readonly skipped: false;
        readonly decision: AgentDecision;
        readonly overlay: RedeployOverlayState;
      };

  interface RedeployProposalSource {
    readonly agentProposal: AgentProposal | null;
    readonly proposalSource: "queue" | "sync" | undefined;
  }

  const applyVetoOverlay = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    overlayPoolAddress: string,
    overlayWarnings: ReadonlyArray<MemoryEntry>,
    overlayRecentDecisions: ReadonlyArray<DecisionRecord>,
    overlayHasOpenPosition: boolean,
  ): Effect.Effect<AgentDecision, never, never> =>
    Effect.gen(function* () {
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // Veto is a safety overlay, applied fail-open exactly as the tail does:
      // a fetch failure leaves the decision unchanged; a returned override is
      // adopted (it may lower confidence or force HOLD).
      const enhanced = yield* agent
        .enhanceDecision(decision, {
          decision,
          pool: candidate.pool,
          metrics: candidate.metrics,
          warnings: overlayWarnings,
          recentDecisions: overlayRecentDecisions,
          hasOpenPosition: overlayHasOpenPosition,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (enhanced) {
        idleRedeployLogger.info("Agent veto override on idle-redeploy", {
          pool: overlayPoolAddress,
          from: decision.action,
          to: enhanced.action,
          fromConfidence: decision.confidence.toFixed(2),
          toConfidence: enhanced.confidence.toFixed(2),
        });
        return enhanced;
      }
      return decision;
    });

  const resolveRedeployProposal = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    overlayPoolAddress: string,
    proposalMode: AgentProposalMode,
    now: number,
    overlayWarnings: ReadonlyArray<MemoryEntry>,
    overlayRecentDecisions: ReadonlyArray<DecisionRecord>,
    overlayHasOpenPosition: boolean,
  ): Effect.Effect<RedeployProposalSource, never, never> =>
    Effect.gen(function* () {
      const snapshot = yield* agentState.getSnapshot();
      let agentProposal: AgentProposal | null =
        findPendingProposal(
          snapshot.pendingProposals,
          overlayPoolAddress,
          proposalMode,
          config.agentProposalStaleMs,
          now,
        ) ?? null;
      let proposalSource: "queue" | "sync" | undefined = agentProposal ? "queue" : undefined;
      // suggest | supervised | full — resolve a queued proposal first
      // (supervised NEVER syncs, mirroring the tail's `!== "supervised"`
      // guard); for full/suggest a sync advisor proposal is attempted within
      // circuit-breaker / backoff bounds. A validated proposal is applied only
      // while the redeploy stays an ENTER; any other adjusted action cancels
      // the redeploy (the overlay constrains, it never turns the redeploy into
      // a different lifecycle action).
      if (!agentProposal && proposalMode !== "supervised") {
        const agentStatus = yield* agent.getStatus().pipe(
          Effect.orElseSucceed(() => ({
            connected: false,
            transport: null,
            lastPromptAt: null,
            errorCount: 0,
          })),
        );
        const latencySkipped = yield* agent.shouldSkipSyncProposal();
        if (
          hasSyncProposalTransport(agentStatus) &&
          getPoolCircuitBreaker(overlayPoolAddress).canTry(now) &&
          !isProposalBackoffActive(proposalBackoff.get(overlayPoolAddress), now) &&
          !latencySkipped
        ) {
          const syncProposal = yield* agent
            .enhanceDecision(decision, {
              decision,
              pool: candidate.pool,
              metrics: candidate.metrics,
              warnings: overlayWarnings,
              recentDecisions: overlayRecentDecisions,
              hasOpenPosition: overlayHasOpenPosition,
            })
            .pipe(
              // Outer deadline mirrors the tail: a stalled reconnect
              // must not stall the redeploy pass past the proposal
              // budget.
              Effect.timeoutOrElse({
                duration: `${config.agentProposalTimeoutMs} millis`,
                orElse: () =>
                  Effect.fail(
                    new Error(
                      `Agent proposal sync timed out after ${config.agentProposalTimeoutMs}ms`,
                    ),
                  ),
              }),
              Effect.orElseSucceed(() => null),
            );
          if (syncProposal && isAgentProposal(syncProposal)) {
            agentProposal = syncProposal;
            proposalSource = "sync";
          }
        }
      }
      return { agentProposal, proposalSource };
    });

  const applyResolvedProposal = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    resolved: RedeployProposalSource,
    proposalMode: AgentProposalMode,
    now: number,
    ctx: IdleRedeployContext,
  ): Effect.Effect<RedeployOverlay, never, never> =>
    Effect.gen(function* () {
      const { agentProposal, proposalSource } = resolved;
      const overlayPoolAddress = candidate.poolAddress;
      if (!agentProposal) return { skipped: false, decision, overlay: emptyRedeployOverlay };
      const proposalToEvaluate: AgentProposal = {
        ...agentProposal,
        ...(agentProposal.originalAction === undefined ? { originalAction: decision.action } : {}),
        ...(agentProposal.originalConfidence === undefined
          ? { originalConfidence: decision.confidence }
          : {}),
      };
      const validation = evaluateAgentProposal(
        proposalToEvaluate,
        {
          openPositions: ctx.openPositions,
          portfolioValueUsd: ctx.portfolioValueUsd,
          recentPnlUsd: ctx.recentPnlUsd,
          poolAddress: overlayPoolAddress,
          originalDecision: decision,
          activeBinId: candidate.pool.activeBinId,
        },
        config,
      );
      if (validation.valid && validation.adjustedDecision) {
        if (proposalMode === "suggest") {
          // Advisory only — the deterministic redeploy decision is kept.
          idleRedeployLogger.info("Agent proposal suggested (advisory) on idle-redeploy", {
            source: proposalSource,
            pool: overlayPoolAddress,
            suggested: validation.adjustedDecision.action,
          });
          return { skipped: false, decision, overlay: emptyRedeployOverlay };
        }
        if (validation.adjustedDecision.action === "ENTER") {
          idleRedeployLogger.info("Agent proposal applied to idle-redeploy", {
            source: proposalSource,
            pool: overlayPoolAddress,
            to: validation.adjustedDecision.action,
          });
          // Follow-up 3655404920: capture the pre-apply decision and flag a
          // real executable change so a later deterministic risk denial can
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          // penalize the advisor exactly as the in-slot tail does.
          const overlayPreApplyDecision = decision;
          const nextDecision = validation.adjustedDecision;
          const overlayAppliedAgentProposal = decisionChangesExecutableBehavior(
            overlayPreApplyDecision,
            nextDecision,
            config.confidenceThreshold,
          );
          const overlayAppliedProposalId =
            proposalSource === "queue" && agentProposal.proposalId
              ? agentProposal.proposalId
              : undefined;
          return {
            skipped: false,
            decision: nextDecision,
            overlay: {
              appliedProposalId: overlayAppliedProposalId,
              preApplyDecision: overlayPreApplyDecision,
              appliedAgentProposal: overlayAppliedAgentProposal,
              proposalValidated: true,
            },
          };
        }
        idleRedeployLogger.info("Agent proposal cancelled idle-redeploy", {
          source: proposalSource,
          pool: overlayPoolAddress,
          to: validation.adjustedDecision.action,
        });
        yield* recordRedeploySkipFor(candidate, cycleId)(
          `[idle-redeploy] [${proposalMode}] agent proposal adjusted to ${validation.adjustedDecision.action} — redeploy cancelled`,
          `[idle-redeploy] agent proposal adjusted to ${validation.adjustedDecision.action}`,
        );
        return { skipped: true };
      }
      // An invalid full/supervised/suggest proposal must not let the
      // redeploy proceed as if unconstrained; arm backoff (mirrors the
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // tail) and skip.
      idleRedeployLogger.warn("Agent proposal rejected on idle-redeploy", {
        source: proposalSource,
        pool: overlayPoolAddress,
        reason: validation.reason,
      });
      proposalBackoff.set(
        overlayPoolAddress,
        nextProposalBackoff(proposalBackoff.get(overlayPoolAddress), now, {
          baseMs: config.agentProposalBackoffBaseMs,
          maxMs: config.agentProposalBackoffMaxMs,
        }),
      );
      getPoolCircuitBreaker(overlayPoolAddress).recordFailure(now);
      if (proposalSource === "queue" && agentProposal.proposalId) {
        yield* agentState.rejectProposal(agentProposal.proposalId).pipe(Effect.ignore);
      }
      return { skipped: false, decision, overlay: emptyRedeployOverlay };
    });

  const checkRedeployOverlayHold = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    appliedProposalId: string | undefined,
  ): Effect.Effect<boolean, never, never> =>
    Effect.gen(function* () {
      const recordSkip = recordRedeploySkipFor(candidate, cycleId);
      const overlayPoolAddress = candidate.poolAddress;
      // Supervised mode gates execution on human approval: without an applied
      // approved queued proposal an ENTER (the redeploy) is held — and the
      // redeploy has no HOLD execution path, so a held redeploy is a skip. Same
      // shared predicate the in-slot tail uses.
      if (
        shouldHoldForSupervisedApproval(
          config.agentiveMode,
          config.agentProposalMode,
          appliedProposalId !== undefined,
          decision.action,
        )
      ) {
        idleRedeployLogger.info("Supervised mode: holding idle-redeploy pending approval", {
          pool: overlayPoolAddress,
        });
        yield* recordSkip(
          `[idle-redeploy] [supervised] awaiting approved proposal — redeploy held (${decision.action})`,
          "[idle-redeploy] supervised mode requires an approved proposal",
        );
        return true;
      }
      // A veto/proposal that forces HOLD means "don't enter"; a defensive
      // non-ENTER override (EXIT/REBALANCE) has no position to act on. The
      // redeploy has nothing to hold or exit, so either is a skip.
      if (decision.action !== "ENTER") {
        idleRedeployLogger.info("Idle-redeploy overlay forced non-ENTER — skipping", {
          pool: overlayPoolAddress,
          action: decision.action,
        });
        yield* recordSkip(
          decision.action === "HOLD"
            ? "[idle-redeploy] vetoed to HOLD by agent overlay — redeploy skipped"
            : `[idle-redeploy] agent overlay adjusted to ${decision.action} — redeploy skipped`,
          decision.action === "HOLD"
            ? "[idle-redeploy] agent overlay forced HOLD"
            : `[idle-redeploy] agent overlay adjusted to ${decision.action}`,
        );
        return true;
      }
      return false;
    });

  const applyRedeployOverlay = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    ctx: IdleRedeployContext,
  ): Effect.Effect<RedeployOverlay, never, never> =>
    Effect.gen(function* () {
      // ── Agent overlay (P1 3654054419): the redeploy deploys capital exactly
      // like a normal ENTER, so under AGENTIC_MODE it must pass through the SAME
      // per-decision overlay the in-slot tail uses, BEFORE risk evaluation —
      // supervised requires an approved queued proposal, veto may lower
      // confidence or force HOLD, and full/suggest are honored within their
      // documented bounds. The overlay can only CONSTRAIN an already-qualified
      // candidate (proceed, adjust-within-bounds, or skip); it never promotes
      // the redeploy past what a normal ENTER would be allowed. Invokes the SAME
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // shared functions in the SAME order as the in-slot tail. AGENTIC_MODE=false
      // (default) skips the whole block → zero behavior change.
      if (!config.agentiveMode) {
        return { skipped: false, decision, overlay: emptyRedeployOverlay };
      }
      const proposalMode = config.agentProposalMode;
      const now = Date.now();
      const overlayPoolAddress = candidate.poolAddress;
      const overlayHasOpenPosition =
        positionsForPool(trackedPositions, overlayPoolAddress).length > 0;
      const overlayWarnings = yield* memory
        .getRelevantContext(`warnings for pool ${overlayPoolAddress}`, 3, overlayPoolAddress)
        .pipe(Effect.orElseSucceed(() => []));
      const overlayRecentDecisions = yield* audit
        .getRecentDecisions(10)
        .pipe(Effect.orElseSucceed(() => []));
      let nextDecision = decision;
      let overlay = emptyRedeployOverlay;
      if (proposalMode === "veto") {
        nextDecision = yield* applyVetoOverlay(
          decision,
          candidate,
          overlayPoolAddress,
          overlayWarnings,
          overlayRecentDecisions,
          overlayHasOpenPosition,
        );
      } else {
        const resolved = yield* resolveRedeployProposal(
          decision,
          candidate,
          overlayPoolAddress,
          proposalMode,
          now,
          overlayWarnings,
          overlayRecentDecisions,
          overlayHasOpenPosition,
        );
        const applied = yield* applyResolvedProposal(
          decision,
          candidate,
          cycleId,
          resolved,
          proposalMode,
          now,
          ctx,
        );
        if (applied.skipped) return { skipped: true };
        nextDecision = applied.decision;
        overlay = applied.overlay;
      }
      const held = yield* checkRedeployOverlayHold(
        nextDecision,
        candidate,
        cycleId,
        overlay.appliedProposalId,
      );
      if (held) return { skipped: true };
      return { skipped: false, decision: nextDecision, overlay };
    });

  const isFundingCapacityFailure = (executionError: string | undefined): boolean =>
    solFundedEntryMode &&
    (isInsufficientTokenBalanceError(executionError) ||
      // dp8 pre-broadcast sim rejection: zero-cost abort before any
      // broadcast — never arms the execution_failures pause.
      (executionError ?? "").includes("mint simulation failed pre-broadcast") ||
      (executionError ?? "").includes("fell short pre-broadcast"));

  const evaluateRedeployRisk = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    ctx: IdleRedeployContext,
    overlay: RedeployOverlayState,
  ): Effect.Effect<
    { approved: true; decision: AgentDecision; riskResult: RiskResult } | { approved: false },
    never,
    never
  > =>
    Effect.gen(function* () {
      // Follow-up 3655404912: apply the SAME bounded allowlisted copy-signal
      // boost the in-slot tail applies before risk evaluation. A redeploy
      // candidate whose base confidence sits just below CONFIDENCE_THRESHOLD
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // must get the same fresh-signal lift as its normal ENTER, or the widened
      // redeploy is rejected on the unboosted confidence while the normal entry
      // is approved. Copy trading disabled → the option is None → zero delta.
      const redeployCopySignalResult =
        copySignalsOption._tag === "Some"
          ? yield* copySignalsOption.value.getBoost(candidate.poolAddress, Date.now())
          : { boost: 0, wallets: [], ignored: 0 };
      let riskedDecision = decision;
      if (redeployCopySignalResult.boost > 0 && riskedDecision.action !== "EXIT") {
        riskedDecision = applyCopySignalBoost(
          riskedDecision,
          redeployCopySignalResult,
          config.copySignalsMaxBoost ?? 0.05,
        );
        idleRedeployLogger.info("Applied bounded copy-trading signal boost on idle-redeploy", {
          pool: candidate.poolAddress,
          boost: redeployCopySignalResult.boost,
          wallets: redeployCopySignalResult.wallets.length,
          ignored: redeployCopySignalResult.ignored,
        });
      }
      // Measured 24h price range from our own snapshots (gate 4a); skipped
      // when the window has <4 samples.
      const observedRange = yield* db
        .getObservedPriceRange(candidate.poolAddress, Date.now() - 86_400_000, Date.now())
        .pipe(Effect.orElseSucceed(() => null));
      const riskCtx = {
        openPositions: ctx.openPositions,
        portfolioValueUsd: ctx.portfolioValueUsd,
        recentPnlUsd: ctx.recentPnlUsd,
        poolAddress: candidate.poolAddress,
        activeBinId: candidate.pool.activeBinId,
        ...(observedRange !== null &&
          observedRange.samples >= 4 && {
            observedPriceRangePct: observedRange.rangePct,
          }),
      };
      // Issue #148: the wallet safety pause is informational in shadow mode
      // (no-send by design) — it must never block a decision there.
      const pauseBlockReason = safetyPauseBlockReason(
        autonomousExecution?.mode,
        activeSafetyPause,
        riskedDecision.action,
      );
      const riskResult: RiskResult =
        pauseBlockReason === null
          ? risk.evaluate(riskedDecision, riskCtx)
          : {
              approved: false,
              reason: pauseBlockReason,
            };
      if (riskResult.adjustedSizeUsd) {
        riskedDecision = {
          ...riskedDecision,
          positionSizeUsd: riskResult.adjustedSizeUsd,
          reasoning: `${riskedDecision.reasoning} (size capped to $${riskResult.adjustedSizeUsd.toFixed(0)})`,
        };
      }
      if (!riskResult.approved) {
        idleRedeployLogger.info("Idle redeploy rejected by risk gate", {
          pool: candidate.poolAddress,
          reason: riskResult.reason,
        });
        yield* alertSvc.sendAlert({
          type: "risk_rejection",
          severity: "warning",
          message: `Risk gate rejected idle-redeploy ENTER on ${candidate.pool.tokenXSymbol}/${candidate.pool.tokenYSymbol}: ${riskResult.reason}`,
          poolAddress: candidate.poolAddress,
          data: { action: "ENTER", reason: riskResult.reason },
        });
        yield* audit
          .recordDecision({
            timestamp: Date.now(),
            cycleId,
            poolAddress: candidate.poolAddress,
            action: "ENTER",
            confidence: riskedDecision.confidence,
            reasoning: riskedDecision.reasoning,
            metrics: candidate.metrics,
            riskResult,
            executed: false,
            paperTrading: config.paperTrading,
          })
          .pipe(Effect.ignore);
        // Follow-up 3655404920: mirror the in-slot tail — a deterministic risk
        // denial after an applied full/supervised proposal rejects the queued
        // proposal and arms backoff / circuit breaker, so the same approved
        // low-confidence proposal is not re-selected every eligible cycle.
        const penalizeAppliedProposal = shouldPenalizeAppliedProposalDenial({
          appliedAgentProposal: overlay.appliedAgentProposal,
          preApplyDecision: overlay.preApplyDecision,
          appliedDecision: riskedDecision,
          isPreApplyRiskApproved: () =>
            overlay.preApplyDecision !== undefined &&
            risk.evaluate(overlay.preApplyDecision, riskCtx).approved,
        });
        yield* recordAppliedProposalRiskDenial(agentState, {
          penalizeAdvisor: penalizeAppliedProposal,
          appliedQueuedProposalId: overlay.appliedProposalId,
          proposalBackoff,
          recordCircuitFailure: penalizeAppliedProposal
            ? (t) => getPoolCircuitBreaker(candidate.poolAddress).recordFailure(t)
            : undefined,
          poolAddress: candidate.poolAddress,
          now: Date.now(),
          backoff: {
            baseMs: config.agentProposalBackoffBaseMs,
            maxMs: config.agentProposalBackoffMaxMs,
          },
        });
        return { approved: false as const };
      }
      // Follow-up 3655404920: a validated proposal that survives risk is a usable
      // advisor response — clear per-pool backoff and reset the breaker, mirroring
      // the in-slot tail (recordAppliedProposalRiskApproval).
      recordAppliedProposalRiskApproval({
        proposalValidated: overlay.proposalValidated,
        proposalBackoff,
        recordCircuitSuccess: () => getPoolCircuitBreaker(candidate.poolAddress).recordSuccess(),
        poolAddress: candidate.poolAddress,
      });
      return { approved: true as const, decision: riskedDecision, riskResult };
    });

  const checkWidenedSize = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
  ): Effect.Effect<boolean, never, never> =>
    Effect.gen(function* () {
      // P2 (3654054429, widened size): the feature's promise is a WIDER entry on
      // an already-qualified pool. Comparison point is the POST-CAP deposit the
      // redeploy would actually deploy — decision.positionSizeUsd after risk
      // gate 6 caps it (riskResult.adjustedSizeUsd was applied above), not the raw
      // proposed/widened figure. It must STRICTLY EXCEED the candidate's normal
      // entry size; otherwise the pass would open a SMALLER second position that
      // consumes a slot and fragments capital despite the feature being a wider
      // entry. A modeled/unknown size (undefined) fails closed to 0 → skip.
      const finalRedeploySizeUsd = decision.positionSizeUsd ?? 0;
      if (finalRedeploySizeUsd <= candidate.normalEntrySizeUsd) {
        idleRedeployLogger.info("Idle redeploy widened size does not exceed normal entry", {
          pool: candidate.poolAddress,
          finalSizeUsd: finalRedeploySizeUsd,
          normalEntrySizeUsd: candidate.normalEntrySizeUsd,
        });
        yield* recordRedeploySkipFor(candidate, cycleId)(
          `[idle-redeploy] widened size $${finalRedeploySizeUsd.toFixed(2)} does not exceed normal entry $${candidate.normalEntrySizeUsd.toFixed(2)} — skipped`,
          "[idle-redeploy] widened size does not exceed normal entry size",
        );
        return false;
      }
      return true;
    });

  type RedeployExecution =
    | { readonly outcome: "stop" }
    | { readonly outcome: "next" }
    | {
        readonly outcome: "done";
        readonly executed: boolean;
        readonly executionError: string | undefined;
      };

  const executeLiveRedeploy = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    entryStrategyMode: EntryStrategyMode,
    entryRangeHalfWidth: number,
    signalTimestamp: number,
    snapshotId: number | undefined,
  ): Effect.Effect<RedeployExecution, never, never> =>
    Effect.gen(function* () {
      // The live path runs the unchanged paper-validation gate first.
      const paperDays = yield* readPaperDays;
      const validation = evaluatePaperValidation({
        paperTrading: false,
        paperDaysAccumulated: paperDays,
        minDays: config.paperValidationMinDays,
        enforce: config.paperValidationEnforce,
      });
      if (!validation.approved) {
        idleRedeployLogger.warn("Idle redeploy blocked by paper-validation gate", {
          pool: candidate.poolAddress,
          reason: validation.reason,
        });
        yield* recordRedeploySkipFor(candidate, cycleId)(
          `[idle-redeploy] [paper-validation] ${validation.reason}`,
          validation.reason,
        );
        return { outcome: "stop" };
      }
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // Issue #170: the same batch wallet-reserve gate as the in-slot ENTER
      // path — a redeploy is a live ENTER and must not spend SOL the batch
      // budget cannot cover (the widened size would make it worse). Skip
      // capacity-limited; the next cycle re-evaluates.
      if (solFundedEntryMode) {
        const redeploySizeUsd = decision.positionSizeUsd;
        if (redeploySizeUsd !== undefined) {
          const neededLamports = estimateEntrySolLamports({
            positionSizeUsd: redeploySizeUsd,
            nativePriceUsd: entryNativePriceUsd,
            poolHasSolLeg: hasNativeSolLeg(candidate.pool),
            // Non-native pools fund the entry from the HELD stablecoin
            // leg (the adapter never swaps ETH into legs for them), so
            // they consume no native ETH beyond gas — reserve the native
            // budget only for pools that actually spend it. Reserving the
            // full size in ETH for a USDG-funded entry double-counted and
            // blocked every non-native deployment on a small wallet.
            solFunded: hasNativeSolLeg(candidate.pool),
          });
          if (!entrySolBudgetKnown || neededLamports > entrySolBudgetLamports) {
            const budgetHuman = entrySolBudgetKnown
              ? (Number(entrySolBudgetLamports) / 1e18).toFixed(4)
              : "unknown";
            const neededHuman = (Number(neededLamports) / 1e18).toFixed(4);
            idleRedeployLogger.info(
              "Idle redeploy skipped — free ETH below entry estimate (wallet reserve)",
              {
                pool: candidate.poolAddress,
                freeSol: budgetHuman,
                neededSol: neededHuman,
              },
            );
            yield* recordRedeploySkipFor(candidate, cycleId)(
              `[idle-redeploy] skipped — free ETH ${budgetHuman} < needed ${neededHuman} (wallet-reserve gate, capacity-limited)`,
              "[idle-redeploy] wallet SOL reserve insufficient",
            );
            yield* finalizeAppliedProposal(agentState, undefined, false, decision.action);
            return { outcome: "next" };
          }
          entrySolBudgetLamports -= neededLamports;
        }
      }
      const liveResult = yield* executeLive(
        {
          adapter,
          strategy,
          db,
          revenueConfigSvc,
          trackedPositions,
          nativePriceUsd: config.nativePriceUsd,
          minNativeForEntryWei: config.minNativeForEntryWei,
          minNativeForGasWei: config.minNativeForGasWei,
          gasReservePct: config.gasReservePct,
          entryMinRangePct: config.entryMinRangePct,
          entryStrategyMode,
          entryRangeHalfWidth,
          reconcileRequestedPools,
          memory,
          unpricedExitWarnedPools,
          ...(autonomousExecution ? { autonomous: autonomousExecution } : {}),
        },
        decision,
        candidate.pool,
        signalTimestamp,
        snapshotId,
      );
      // A live redeploy moved funds out of the wallet: re-read so the rest
      // of the engine sees the post-transaction balance (mirrors the
      // in-slot tail). A failed re-read blocks further entries this cycle,
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // exactly as after a normal live ENTER.
      if (liveResult.executed) {
        lastWalletBalanceUsd = yield* adapter.getWalletBalanceUsd().pipe(
          Effect.catch(() => {
            liveEntriesBlockedRestOfCycle = true;
            idleRedeployLogger.warn(
              "Wallet balance refresh failed after live idle-redeploy entry — blocking further entries this cycle",
              { pool: candidate.poolAddress },
            );
            return Effect.succeed(lastWalletBalanceUsd);
          }),
        );
      }
      // Issue #170: refresh the batch SOL budget after the live redeploy
      // attempt (executed or failed — a partial prep swap may have spent
      // SOL). Fail closed on read failure: budget 0 blocks further
      // SOL-funded entries this cycle.
      if (solFundedEntryMode) {
        entrySolBudgetLamports = yield* adapter.getNativeBalance().pipe(
          Effect.map((lamports) => freeEntrySolLamports(lamports)),
          Effect.orElseSucceed(() => 0n),
        );
        entrySolBudgetKnown = true;
      }
      return { outcome: "done", executed: liveResult.executed, executionError: liveResult.error };
    });

  const dispatchRedeployExecution = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycleId: string,
    signalTimestamp: number,
    snapshotId: number | undefined,
  ): Effect.Effect<RedeployExecution, never, never> =>
    Effect.gen(function* () {
      // Same entry-mode / range-width resolution the in-slot tail uses.
      const entryStrategyMode: EntryStrategyMode =
        config.entryStrategyType === "auto"
          ? recommendStrategyMode({
              volatilityStddev: candidate.volatilityStddev,
              highVolThreshold: config.volatilityExitStddev,
              netDriftBins: candidate.netDriftBins,
            })
          : config.entryStrategyType;
      const entryRangeHalfWidth = resolveRangeHalfWidth({
        binStep: candidate.pool.binStep,
        configuredBaseHalfWidth: config.entryRangeHalfWidthBins,
        adaptiveEnabled: config.volatilityAdaptiveRanges,
        volatilityStddev: candidate.volatilityStddev,
        maxFullRangeBins: config.maxRebalanceRangeBins,
      });
      if (config.paperTrading) {
        const paperResult = yield* executePaper(
          {
            db,
            trackedPositions,
            strategy,
            entryStrategyMode,
            entryRangeHalfWidth,
            paperGasCostUsd: config.paperGasCostUsd,
          },
          decision,
          candidate.pool,
          signalTimestamp,
          snapshotId,
        );
        return {
          outcome: "done",
          executed: paperResult.executed,
          executionError: paperResult.error,
        };
      }
      if (config.autonomousTokenMode === "shadow") {
        // Shadow mode is no-send for live execution. The in-slot tail skips
        // every non-HOLD decision in shadow mode; the redeploy pass must apply
        // the same contract BEFORE dispatching — otherwise a shadow-mode live
        // setup (PAPER_TRADING=false) would fund and open a REAL position
        // through executeLive while the operator believes nothing sends (and
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        // the autonomous context would even tag the tx as an autonomous
        // operation). The redeploy has no HOLD execution path, so the
        // shadow-skipped redeploy is a recorded skip, not a paper entry.
        idleRedeployLogger.info("Shadow mode: idle redeploy skipped (no-send)", {
          pool: candidate.poolAddress,
        });
        yield* recordRedeploySkipFor(candidate, cycleId)(
          "[idle-redeploy] skipped — AUTONOMOUS_TOKEN_MODE=shadow blocks live execution (no-send)",
          "[idle-redeploy] shadow mode is no-send for live entries",
        );
        return { outcome: "next" };
      }
      return yield* executeLiveRedeploy(
        decision,
        candidate,
        cycleId,
        entryStrategyMode,
        entryRangeHalfWidth,
        signalTimestamp,
        snapshotId,
      );
    });

  const finalizeRedeployOutcome = (
    decision: AgentDecision,
    candidate: IdleRedeployCandidate,
    cycle: AgentCycle,
    idleCapitalUsd: number,
    overlayAppliedProposalId: string | undefined,
    riskResult: RiskResult,
    executed: boolean,
    executionError: string | undefined,
  ): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      if (isInsufficientTokenBalanceError(executionError)) {
        const backoff = nextEntryFailureBackoff(entryFailureBackoff.get(candidate.poolAddress));
        entryFailureBackoff.set(candidate.poolAddress, backoff);
      } else if (executed) {
        entryFailureBackoff.delete(candidate.poolAddress);
        if (autonomousExecution) {
          const autonomousCandidate = [...autonomousCandidates.values()].find(
            (item) => item.poolAddress === candidate.poolAddress && item.state === "eligible",
          );
          if (autonomousCandidate) {
            const enteredCandidate = transitionCandidate(
              autonomousCandidate,
              { kind: "entry_confirmed", occurredAt: Date.now() },
              {
                minHealthyScans: config.candidateMinHealthyScans,
                minObservationMs: config.candidateMinObservationMs,
              },
            );
            autonomousCandidates.set(enteredCandidate.id, enteredCandidate);
            yield* db.saveTokenCandidate(enteredCandidate).pipe(Effect.ignore);
          }
        }
      }
      // Consume an approved queued proposal (supervised) once the redeploy
      // outcome is final — same helper the in-slot tail uses. A failed execution
      // retains it for retry next cycle.
      yield* finalizeAppliedProposal(
        agentState,
        overlayAppliedProposalId,
        executed,
        decision.action,
      );
      if (executed) {
        cycle.poolsExecuted++;
        recordExecutionOutcome(true);
        sessionEntriesExecuted++;
        idleRedeployLogger.info("Idle capital redeployed", {
          pool: candidate.poolAddress,
          sizeUsd: decision.positionSizeUsd,
          idleCapitalUsd,
          paperTrading: config.paperTrading,
        });
      } else if (!isFundingCapacityFailure(executionError)) {
        // Issue #170: in SOL-funded mode a redeploy failing on a funding
        // condition is a wallet-capacity outcome — never arms the
        // execution_failures pause (plain live keeps its pause-breaker teeth).
        cycle.poolsFailed++;
        recordExecutionOutcome(false);
      }
      yield* audit
        .recordDecision({
          timestamp: Date.now(),
          cycleId: cycle.cycleId,
          poolAddress: candidate.poolAddress,
          action: "ENTER",
          confidence: decision.confidence,
          reasoning: decision.reasoning,
          metrics: candidate.metrics,
          riskResult,
          executed,
          error: executionError,
          paperTrading: config.paperTrading,
        })
        .pipe(Effect.ignore);
      cycle.decisions.push(decision);
    });

  // ─── Idle-capital auto-redeploy pass (opt-in) ─────────────────────────────

  /**
   * Deploy idle wallet capital into the cycle's best qualified entry
   * candidate at a wider (still fully capped) size. Candidates passed their
   * in-pool ENTER gates this cycle; this pass re-runs
   * evaluatePerPoolAllocation and the risk tail VERBATIM before execution —
   * caps can reject or shrink, the pass never bypasses a gate, and never
   * re-runs pool screening (cooldown, wallet-read, paper-validation and
   // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
   * token-risk stand as decided in-pool). At most one redeploy ENTER per
   * cycle. Failures degrade to an audited skip.
   */
  const runIdleRedeployPass = (
    candidates: ReadonlyArray<IdleRedeployCandidate>,
    cycle: AgentCycle,
    executedExitPools: ReadonlySet<string>,
  ): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const cycleId = cycle.cycleId;

      const ctx = yield* resolveIdleRedeployContext(candidates.length);
      if (!ctx) return;
      const { idleCapitalUsd } = ctx;
      // Follow-up 3655288395: walk candidates in score order and dispatch the
      // FIRST one that survives every fresh gate. A per-candidate rejection
      // (backoff, allocation headroom, widened-size, overlay, risk) `continue`s
      // to the next candidate with its own audit record; a cycle-global abort
      // (max open positions, size floor, live paper-validation) or a dispatched
      // execution `return`s. At most one redeploy ENTER per cycle.
      const sortedCandidates = [...candidates].sort((a, b) => b.entryScore - a.entryScore);
      for (const candidate of sortedCandidates) {
        // Follow-up 3655404926: a pool whose EXIT actually executed earlier THIS
        // cycle (raw deterministic OR an agent overlay that flipped HOLD→EXIT and
        // executed it after this candidate was captured) may NOT re-enter in the
        // same cycle — the no-exit-and-reenter invariant (AGENTS.md §multiple-
        // positions). The fresh position-count gates alone miss it: the exit freed
        // the slot, so the count re-check passes. Exclude by executed-exit pool.
        const gated = yield* gateRedeployCandidate(candidate, ctx, cycleId, executedExitPools);
        if (gated.outcome === "abort") return;
        if (gated.outcome === "skip") continue;
        let decision = gated.decision;

        // ── Agent overlay (P1 3654054419): the redeploy deploys capital exactly
        // like a normal ENTER, so under AGENTIC_MODE it must pass through the SAME
        // per-decision overlay evaluatePool's tail uses, BEFORE risk evaluation —
        // supervised requires an approved queued proposal, veto may lower
        // confidence or force HOLD, and full/suggest are honored within their
        // documented bounds. The overlay can only CONSTRAIN an already-qualified
        // candidate (proceed, adjust-within-bounds, or skip); it never promotes
        // the redeploy past what a normal ENTER would be allowed. Invokes the SAME
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        // shared functions in the SAME order as the in-slot tail. AGENTIC_MODE=false
        // (default) skips the whole block → zero behavior change.
        const overlaid = yield* applyRedeployOverlay(decision, candidate, cycleId, ctx);
        if (overlaid.skipped) continue;
        decision = overlaid.decision;
        const { appliedProposalId: overlayAppliedProposalId } = overlaid.overlay;
        const risked = yield* evaluateRedeployRisk(
          decision,
          candidate,
          cycleId,
          ctx,
          overlaid.overlay,
        );
        if (!risked.approved) continue;
        decision = risked.decision;

        if (!(yield* checkWidenedSize(decision, candidate, cycleId))) continue;

        const signalTimestamp = Date.now();
        const signalSnapshotId = yield* db
          .saveSignalSnapshot({
            poolAddress: candidate.poolAddress,
            timestamp: signalTimestamp,
            feeIlRatio: candidate.metrics.feeIlRatio,
            volumeAuthenticity: candidate.metrics.volumeAuthenticity,
            binUtilization: candidate.metrics.binUtilization,
            tvlUsd: candidate.pool.tvlUsd,
            tvlVelocity: candidate.metrics.tvlVelocity,
            volatilityStddev: candidate.volatilityStddev,
            binStep: candidate.pool.binStep,
            action: decision.action,
            confidence: decision.confidence,
          })
          .pipe(Effect.orElseSucceed(() => null));

        const snapshotId = signalSnapshotId ?? undefined;
        const exec = yield* dispatchRedeployExecution(
          decision,
          candidate,
          cycleId,
          signalTimestamp,
          snapshotId,
        );
        if (exec.outcome === "stop") return;
        if (exec.outcome === "next") continue;

        yield* finalizeRedeployOutcome(
          decision,
          candidate,
          cycle,
          idleCapitalUsd,
          overlayAppliedProposalId,
          risked.riskResult,
          exec.executed,
          exec.executionError,
        );
        return;
      }
    });

  // ─── Market-scan universe refresh ─────────────────────────────────────────
  // Re-runs the market gate on MARKET_SCAN_REFRESH_INTERVAL_MS: fetch the
  // top-N pages of the TVL-ranked Meteora universe, gate by TVL / fee APR /
  // volume turnover / token safety / bin step, and rebuild the active
  // top-K set. Pools that stop qualifying drop out of the active set next
  // cycle (held positions stay scanned via refreshPoolsToScan). Every
  // failure path fails open: the last ranked set keeps serving.
  const refreshMarketUniverse = (now: number): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      if (config.marketScanEnabled !== true) return;
      if (now - lastMarketRefreshAt < (config.marketScanRefreshIntervalMs ?? 1_800_000)) return;
      lastMarketRefreshAt = now;

      let discovered: ReadonlyArray<DiscoveredPool> = [];
      if (adapter.discoverPoolsTopPages !== undefined) {
        discovered = yield* adapter
          .discoverPoolsTopPages(config.marketScanUniversePages ?? 3)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<DiscoveredPool>));
      }
      // EVM path: Krystal universe carries measured fees/TVL; adapter log-scan
      // discovery returns zeroed economics and cannot feed the market gate.
      if (discovered.length === 0 && config.krystalEnabled !== false) {
        const universe = yield* krystal.getUniverse();
        discovered = [...universe.entries()].map(([address, stats]) =>
          krystalStatsToDiscoveredPool(address, stats),
        );
        if (config.liveEntryNativeLegOnly === true && !config.paperTrading) {
          const nativeLike = (m: string): boolean =>
            m.toLowerCase() === NATIVE_MINT.toLowerCase() ||
            m.toLowerCase() === WETH9.toLowerCase();
          discovered = discovered.filter(
            (pool) => nativeLike(pool.tokenX) || nativeLike(pool.tokenY),
          );
        }
      }
      if (discovered.length === 0) {
        logger.warn("Market scan: universe fetch returned nothing — keeping last ranked set");
        return;
      }
      const { ranked } = gateAndRankMarketPools(discovered, buildMarketGateConfig(config));
      marketRankedPools = ranked;
      const activeCount = marketScanActiveCount(config);
      marketScanPools.clear();
      for (const rank of ranked.slice(0, activeCount)) {
        marketScanPools.add(rank.pool.address);
      }
      logger.info("Market scan: universe gate refreshed", {
        universe: discovered.length,
        passed: ranked.length,
        active: marketScanPools.size,
        top: formatTopMarketRanks(ranked),
      });
    });

  // ─── Rotation metrics (session-scoped) ─────────────────────────────────
  // Counters since process start for the high-frequency-rotation profile:
  // ENTER/EXIT executions and the average age of tracked positions. Logged
  // at the end of every cycle so throughput is measurable, not guessed.
  let sessionEntriesExecuted = 0;
  let sessionExitsExecuted = 0;

  // ─── Scan cycle ────────────────────────────────────────────────────────

  const processSettlementPhase = (): Effect.Effect<number, never, never> =>
    Effect.gen(function* () {
      let oldestSettlementAgeMs = 0;
      if (!autonomousExecution) return oldestSettlementAgeMs;
      const settlementNow = Date.now();
      const settlementJobs: SettlementJobRecord[] = [
        ...(yield* db
          .listSettlementJobs(
            autonomousExecution.walletAddress,
            autonomousExecution.agentInstanceId,
          )
          .pipe(Effect.orElseSucceed(() => []))),
      ];
      // Issue #166: sweep wallet tokens with no backing position or active
      // settlement job (dead rollback settlements, failed swap-funded
      // entries) into fresh sell jobs, so a token stranded by a terminal
      // settlement gets re-queued automatically. New jobs process this cycle.
      if (autonomousExecution.mode !== "shadow") {
        const orphanJobs = yield* sweepOrphanSettlements({
          adapter,
          db,
          walletAddress: autonomousExecution.walletAddress,
          agentInstanceId: autonomousExecution.agentInstanceId,
          settlementMaxPendingMs: autonomousExecution.settlementMaxPendingMs,
          settlementDustUsd: autonomousExecution.settlementDustUsd,
          now: settlementNow,
        });
        for (const job of orphanJobs) {
          yield* db.saveSettlementJob(job).pipe(Effect.ignore);
        }
        settlementJobs.push(...orphanJobs);
      }
      const processedJobs = yield* processSettlementJobs({
        adapter,
        db,
        jobs: settlementJobs,
        mode: autonomousExecution.mode,
        now: settlementNow,
        maxSwapSlippageBps: config.maxSwapSlippageBps,
        settlementDustUsd: autonomousExecution.settlementDustUsd,
      });
      oldestSettlementAgeMs = oldestActiveSettlementAgeMs(processedJobs, Date.now());
      if (
        oldestSettlementAgeMs > config.settlementMaxPendingMs &&
        activeSafetyPause?.resolvedAt !== null
      ) {
        activeSafetyPause = {
          walletAddress: autonomousExecution.walletAddress,
          agentInstanceId: autonomousExecution.agentInstanceId,
          reason: "settlement_overdue",
          triggeredAt: settlementNow,
          resolvedAt: null,
        };
        yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
      } else if (
        activeSafetyPause?.resolvedAt === null &&
        activeSafetyPause.reason === "settlement_overdue" &&
        processedJobs.every((job) => job.status === "confirmed" || job.status === "terminal")
      ) {
        // Issue #166: a settlement_overdue pause must not outlive the
        // settlements that raised it — once nothing is in flight (429
        // retries finally sold the token, or the orphan sweep recovered
        // it), auto-resolve instead of latching until `beam resume`.
        activeSafetyPause = { ...activeSafetyPause, resolvedAt: settlementNow };
        yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
      }
      activeSafetyPause = yield* db
        .getSafetyPause(autonomousExecution.walletAddress, autonomousExecution.agentInstanceId)
        .pipe(Effect.orElseSucceed(() => activeSafetyPause));
      return oldestSettlementAgeMs;
    });

  const resolveCycleExecutionFailuresPause = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Issue #182: an armed execution_failures pause must not outlive the
      // failure spike that raised it. Runs at the TOP of the cycle, before
      // any pool is decided — a resolved latch must not block the very cycle
      // that clears it (the daily_drawdown analog resolves per-pool before
      // that pool's decisions for the same reason). The counter is decayed
      // to 0 after every quiet cycle (see the end-of-cycle decay below), so
      // "below the threshold" is the recovery signal for restarts AND
      // mid-run spikes; the end-of-cycle arm block re-arms only when a cycle
      // genuinely breaches again. `beam resume` remains an operator override.
      if (
        autonomousExecution &&
        activeSafetyPause !== null &&
        activeSafetyPause.resolvedAt === null &&
        activeSafetyPause.reason === "execution_failures" &&
        shouldAutoResolveExecutionFailuresPause({
          mode: autonomousExecution.mode,
          consecutiveExecutionFailures,
          maxConsecutiveExecutionFailures: config.maxConsecutiveExecutionFailures,
        })
      ) {
        activeSafetyPause = { ...activeSafetyPause, resolvedAt: Date.now() };
        yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
      }
    });

  const refreshCycleWallet = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // F6: tick paper-trading day counter once per cycle.
      if (config.paperTrading) {
        yield* tickPaperDays;
      }
      // Single chain reconciliation of the wallet value for this cycle. Read
      // ONCE here and reuse for every pool's risk/sizing context — a per-pool
      // read both wasted RPC and let a transient failure blank individual
      // pools. Paper mode (and walletless live) uses the configured paper
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // portfolio as the single source of truth.
      let walletDegradationWarned = false;
      // Fresh cycle: a previous cycle's blocked-entry state must not leak in.
      liveEntriesBlockedRestOfCycle = false;
      if (adapter.hasWallet() && !config.paperTrading) {
        lastWalletBalanceUsd = yield* adapter.getWalletBalanceUsd().pipe(
          // Runs only on the success channel: a failed read skips this and the
          // catch below reuses the (possibly fictional) stale value, so the
          // ENTER gate stays fail-closed until a real balance is observed.
          Effect.tap(() =>
            Effect.sync(() => {
              walletEverReadSuccessfully = true;
            }),
          ),
          Effect.catch((err) => {
            // Live degradation only: a transient wallet read must never fail a
            // pool or blank a cycle's screening. Reuse the last known value
            // (stale) and warn once for this cycle, then keep evaluating.
            if (!walletDegradationWarned) {
              walletDegradationWarned = true;
              console.error("Live wallet balance unavailable; reusing last known value", {
                error: String(err),
              });
            }
            return Effect.succeed(lastWalletBalanceUsd);
          }),
        );
      } else {
        lastWalletBalanceUsd = config.paperPortfolioUsd;
      }
      // One batched mark pass replaces one position enumeration + pool-state
      // and price read chain per held position. On failure, keep the existing
      // per-position fail-open fallback below rather than blocking exits.
      if (
        adapter.hasWallet() &&
        !config.paperTrading &&
        adapter.getAllPositionValuesUsd !== undefined
      ) {
        const walletAddress = adapter.getWalletAddress();
        if (walletAddress !== null) {
          positionValuesThisCycle = yield* adapter.getAllPositionValuesUsd(walletAddress).pipe(
            Effect.catch((err) => {
              console.warn("Batched position marks unavailable; using per-position fallback", {
                err: String(err),
              });
              return Effect.succeed(null);
            }),
          );
        }
      }
    });

  const hydrateChallengePeak = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Challenge hard floor (safety audit): track all-time peak equity and
      // persist it — a rug sequence must not re-deploy the wallet into more
      // losses below the floor. Loaded at boot from the DB; updated here.
      if (config.challengeMode === true && challengePeakEquityUsd <= 0) {
        const persistedPeak = yield* db
          .getMetadata("challenge_peak_equity_usd")
          .pipe(Effect.orElseSucceed(() => null));
        const parsed = persistedPeak !== null ? Number(persistedPeak) : 0;
        challengePeakEquityUsd = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        // Paper-era pollution guard: the peak tracker also ran during PAPER
        // trading (fake $19k book + $10k seed -> a $29k peak), and a live
        // wallet at ~$40 would sit permanently below 50% of it — the hard
        // floor would block every ENTER forever. On a live boot, a stored
        // peak that is absurd relative to the real wallet is re-seeded to the
        // wallet's actual equity; only live trading moves it forward.
        if (
          !config.paperTrading &&
          adapter.hasWallet() &&
          challengePeakEquityUsd > 0 &&
          lastWalletBalanceUsd > 0 &&
          challengePeakEquityUsd > lastWalletBalanceUsd * 5
        ) {
          logger.warn(
            "Resetting challenge peak equity — paper-era peak is inconsistent with the live wallet",
            {
              storedPeak: challengePeakEquityUsd,
              walletEquity: lastWalletBalanceUsd,
            },
          );
          challengePeakEquityUsd = lastWalletBalanceUsd;
          yield* db
            .setMetadata("challenge_peak_equity_usd", String(Math.round(lastWalletBalanceUsd)))
            .pipe(Effect.ignore);
        }
      }
      if (config.challengeMode === true) {
        const positionsValueUsd = Array.from(trackedPositions.values()).reduce(
          (sum, p) => sum + p.currentValueUsd,
          0,
        );
        const portfolioUsd = lastWalletBalanceUsd + positionsValueUsd;
        if (portfolioUsd > challengePeakEquityUsd) {
          challengePeakEquityUsd = portfolioUsd;
          yield* db
            .setMetadata("challenge_peak_equity_usd", String(Math.round(challengePeakEquityUsd)))
            .pipe(Effect.ignore);
        }
      }
    });

  const hydrateChallengeCooldowns = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Challenge loss cooldowns (safety audit): per-pool re-entry bars from
      // loss exits lived only in a session Map — a restart let a just-crashed
      // pool re-ENTER while its stale Krystal drawdown still read healthy.
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // Persist the map (JSON blob, same metadata store as peak equity) and
      // hydrate at boot.
      if (config.challengeMode !== true || challengeLossCooldownUntil.size > 0) return;
      const persistedCooldowns = yield* db
        .getMetadata("challenge_loss_cooldowns")
        .pipe(Effect.orElseSucceed(() => null));
      if (persistedCooldowns === null) return;
      yield* Effect.try({
        try: () => {
          for (const [pool, until] of Object.entries(
            parseJsonOr<Record<string, number>>(persistedCooldowns, {}),
          )) {
            const untilMs = typeof until === "number" ? until : Number(until);
            if (Number.isFinite(untilMs) && untilMs > Date.now()) {
              challengeLossCooldownUntil.set(pool.toLowerCase(), untilMs);
            }
          }
        },
        // Malformed blob — start with an empty cooldown map.
        catch: () => undefined,
      }).pipe(Effect.ignore);
    });

  const hydrateChallengeFirstSeen = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Challenge pool first-seen clock (safety audit): the 6h launch-rug age
      // gate reads this map — persisted so restarts don't reset every pool's
      // clock to "now" and silently block all ENTERs for 6h post-reboot.
      if (config.challengeMode !== true || poolFirstSeenAt.size > 0) return;
      const persistedFirstSeen = yield* db
        .getMetadata("challenge_pool_first_seen")
        .pipe(Effect.orElseSucceed(() => null));
      if (persistedFirstSeen === null) return;
      yield* Effect.try({
        try: () => {
          for (const [pool, seenAt] of Object.entries(
            parseJsonOr<Record<string, number>>(persistedFirstSeen, {}),
          )) {
            const seenMs = typeof seenAt === "number" ? seenAt : Number(seenAt);
            if (Number.isFinite(seenMs) && seenMs > 0) {
              poolFirstSeenAt.set(pool.toLowerCase(), seenMs);
            }
          }
        },
        // Malformed blob — start with an empty first-seen map.
        catch: () => undefined,
      }).pipe(Effect.ignore);
    });

  const hydrateChallengeRotations = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Fee-Truth rotation confirmations (rules 7+9): consecutive-observation
      // counts per exit|enter pair, loaded once so a restart cannot re-arm
      // rotation on a single good cycle.
      if (config.challengeMode !== true || rotationConfirmations.size > 0) return;
      const persisted = yield* db
        .getRotationObservations()
        .pipe(
          Effect.orElseSucceed(
            () => [] as ReadonlyArray<{ pairKey: string; obsCount: number; updatedAt: number }>,
          ),
        );
      for (const row of persisted) {
        if (Number.isInteger(row.obsCount) && row.obsCount >= 0) {
          rotationConfirmations.set(row.pairKey, row.obsCount);
        }
      }
    });

  const refreshCycleSolBudget = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Issue #170: batch wallet-reserve gate — refresh the per-cycle native
      // SOL budget for SOL-funded entries. One read, reused by every ENTER
      // gate this cycle; a failed read leaves the budget UNKNOWN and the gate
      // skips entries fail-closed (never commit SOL the engine cannot confirm).
      // The USD→lamports estimate keys off the LIVE NATIVE price read fresh
      // every cycle (the static NATIVE_PRICE_USD config was a Solana-era $150
      // fallback that floored the real ~$1880 ETH price and over-reserved
      // every entry ~12x, silently skipping all live ENTERs on a small
      // wallet). Live-first: the feed is the freshest price available and
      // entry-prep sizes swaps at live prices; a failed live price read fails
      // closed with the balance read (price-cache hit when the cycle-top
      // wallet snapshot already priced SOL).
      entrySolBudgetLamports = 0n;
      entryNativePriceUsd = 0;
      if (adapter.hasWallet() && !config.paperTrading && solFundedEntryMode) {
        // Recover WETH parked by a failed live ENTER (wrap-then-dry-run-abort:
        // the mint dry-run reverts pre-broadcast, but the wrap already spent
        // native ETH → WETH). Unwrap it back so the wallet-reserve budget can
        // fund the next attempt instead of idling with the capital split.
        // Fail-open: a recover failure leaves the budget as-is (fail closed).
        if (adapter.unwrapWethToNative !== undefined) {
          yield* adapter.unwrapWethToNative().pipe(Effect.ignore);
        }
        const nativeSol = yield* adapter.getNativeBalance().pipe(
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          Effect.map((lamports) => ({ ok: true as const, lamports })),
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          Effect.orElseSucceed(() => ({ ok: false as const, lamports: 0n })),
        );
        const liveNativePrice = yield* adapter
          .getTokenPrices([NATIVE_MINT], { useFallback: false })
          .pipe(
            Effect.map((prices) => prices[NATIVE_MINT]),
            Effect.orElseSucceed(() => undefined),
          );
        const priceOk =
          typeof liveNativePrice === "number" &&
          Number.isFinite(liveNativePrice) &&
          liveNativePrice > 0;
        if (nativeSol.ok && priceOk) {
          entrySolBudgetLamports = freeEntrySolLamports(nativeSol.lamports);
          // Live-first dynamic price: the feed is refreshed every cycle, so no
          // stale config ceiling applies. Over-reservation is still safe — the
          // entry-failure backoff handles any residual price drift — and a
          // failed/absent live read fails closed above (budget unknown).
          entryNativePriceUsd = liveNativePrice;
          entrySolBudgetKnown = true;
        } else {
          entrySolBudgetKnown = false;
          logger.warn(
            !nativeSol.ok
              ? "Native SOL balance unavailable — SOL-funded entries skipped this cycle (fail closed)"
              : "NATIVE price unavailable or unset — SOL-funded entries skipped this cycle (fail closed)",
          );
        }
      } else {
        entrySolBudgetKnown = false;
      }
    });

  const logWalletComposition = (): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Periodic wallet composition log for drift auditability. Native SOL is
      // held by the System Program — not an SPL mint — so getWalletHoldings()
      // omits it. Read it separately and include it so SOL-heavy wallets
      // (including SOL-only wallets, which previously produced no snapshot at
      // all) are fully explained by the drift log.
      if (adapter.hasWallet() && !config.paperTrading && scanCount % 10 === 0) {
        yield* Effect.forkChild(
          Effect.gen(function* () {
            const raw = yield* Effect.all([
              adapter.getWalletHoldings().pipe(Effect.orElseSucceed(() => null)),
              adapter.getNativeBalance().pipe(Effect.orElseSucceed(() => null)),
            ]);
            const [holdings, nativeSolLamports] = raw;
            if (holdings === null || nativeSolLamports === null) {
              return;
            }
            const breakdown: Array<{ mint: string; amount: string }> = [];
            if (nativeSolLamports > 0n) {
              breakdown.push({
                mint: "(native ETH)",
                amount: (Number(nativeSolLamports) / 1e18).toFixed(6),
              });
            }
            for (const [mint, bal] of holdings.entries()) {
              // ponytail: native already logged as "(native ETH)" above — skip the
              // 0x0000… holdings entry so the snapshot doesn't double-log it.
              if (mint.toLowerCase() === NATIVE_MINT.toLowerCase()) continue;
              breakdown.push({
                mint: `${mint.slice(0, 8)}...`,
                amount: (Number(bal.amountAtomic) / 10 ** bal.decimals).toFixed(
                  Math.min(bal.decimals, 6),
                ),
              });
            }
            if (breakdown.length > 0) {
              logger.info("Wallet composition snapshot (every 10 cycles)", {
                totalUsd: lastWalletBalanceUsd.toFixed(2),
                tokens: breakdown,
                scanCount,
              });
            }
          }).pipe(Effect.ignore),
        );
      }
    });

  const runPoolScanLoop = (
    cycle: AgentCycle,
    idleRedeployCandidates: IdleRedeployCandidate[],
    executedExitPools: Set<string>,
    getPrefetched: (poolAddress: string) => { state: PoolState; bins: BinArray | null } | undefined,
  ): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Warm the pool-stats cache for the WHOLE scan set with one batched
      // GeckoTerminal request (≤30 addresses per call, live-verified) before the
      // per-pool loop. Without this every pool spends its own request, and the
      // keyless 30 req/min budget is per IP — several agents on one host trip
      // 429 on each other even though each paces its own requests. Batching also
      // makes the per-pool 2.1s pacing irrelevant to wall-clock cycle time.
      const prefetchGecko = gecko.prefetchPools;
      if (config.geckoTerminalEnabled !== false && prefetchGecko !== undefined) {
        yield* prefetchGecko(poolsToScan).pipe(Effect.ignore);
      }

      for (const poolAddress of poolsToScan) {
        // A pool yields one decision per held position plus at most one ENTER.
        const decisions = yield* evaluatePool(
          poolAddress,
          cycle,
          idleRedeployCandidates,
          executedExitPools,
          getPrefetched(poolAddress),
        ).pipe(
          Effect.catch((err) => {
            cycle.poolsFailed++;
            coreDataFailuresThisCycle++;
            console.error("Error processing pool", { poolAddress, err: String(err) });
            try {
              errorReporter.report(err instanceof Error ? err : new Error(String(err)), {
                severity: "medium",
                cycleId: cycle.cycleId,
                poolAddress,
              });
            } catch (telemetryError) {
              console.warn("Error reporter failed while recording pool failure", {
                poolAddress,
                error: String(telemetryError),
              });
            }
            return Effect.succeed(null);
          }),
        );
        if (decisions && decisions.length > 0) {
          cycle.decisions.push(...decisions);
          cycle.poolsDecided++;
        }
        cycle.poolsScanned++;
      }
    });

  const runRedeployAndDecay = (
    cycle: AgentCycle,
    idleRedeployCandidates: IdleRedeployCandidate[],
    executedExitPools: Set<string>,
    oldestSettlementAgeMs: number,
  ): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      // Idle-capital auto-redeploy pass (opt-in): when idle wallet capital
      // exceeds the threshold and qualified candidates exist, deploy into the
      // top-scored one — routed through the UNCHANGED allocation + risk tail,
      // so caps can reject/shrink but no gate is bypassed. A live-entry block
      // (failed post-tx wallet re-read earlier this cycle) skips the pass so
      // allocation math never runs on a stale balance.
      if (
        config.idleRedeployEnabled &&
        idleRedeployCandidates.length > 0 &&
        !liveEntriesBlockedRestOfCycle
      ) {
        yield* runIdleRedeployPass(idleRedeployCandidates, cycle, executedExitPools);
      }
      consecutiveCoreDataFailures =
        cycle.poolsScanned > 0 && coreDataFailuresThisCycle >= cycle.poolsScanned
          ? consecutiveCoreDataFailures + 1
          : 0;
      // Issue #182: quiet-cycle decay BEFORE the arm evaluates — a cycle with
      // no execution failures resets the consecutive counter, so a stale
      // breach from a previous spike can never re-arm the pause in the same
      // pass the cycle-top resolver cleared it (which would toggle the latch
      // every cycle instead of letting it stay resolved).
      consecutiveExecutionFailures = decayExecutionFailureCounter(
        consecutiveExecutionFailures,
        executionFailuresThisCycle,
      );
      if (autonomousExecution && activeSafetyPause?.resolvedAt !== null) {
        const pauseReason = shouldTriggerSafetyPause({
          dailyDrawdownPct,
          maxDailyDrawdownPct: config.maxDailyDrawdownPct,
          consecutiveCoreDataFailures,
          consecutiveExecutionFailures,
          maxConsecutiveExecutionFailures: config.maxConsecutiveExecutionFailures,
          oldestSettlementAgeMs,
          settlementMaxPendingMs: config.settlementMaxPendingMs,
        });
        if (pauseReason) {
          activeSafetyPause = {
            walletAddress: autonomousExecution.walletAddress,
            agentInstanceId: autonomousExecution.agentInstanceId,
            reason: pauseReason,
            triggeredAt: Date.now(),
            resolvedAt: null,
          };
          yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
        }
      }
    });

  const pruneAndReportCycle = (cycle: AgentCycle): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      cycle.completedAt = Date.now();
      const durationMs = cycle.completedAt - cycle.startedAt;
      console.info("Scan cycle complete", {
        cycleId: cycle.cycleId,
        scanned: cycle.poolsScanned,
        decided: cycle.poolsDecided,
        executed: cycle.poolsExecuted,
        failed: cycle.poolsFailed,
        durationSec: (durationMs / 1000).toFixed(1),
        rotation: {
          entriesExecuted: sessionEntriesExecuted,
          exitsExecuted: sessionExitsExecuted,
          avgPositionAgeMin: Number(
            avgTrackedPositionAgeMin(trackedPositions, Date.now()).toFixed(1),
          ),
        },
      });
      // Prune expired memories after each cycle
      yield* memory.pruneExpired().pipe(Effect.ignore);
      // Prune pool_snapshots past the retention window (they grow every
      // cycle). Runs at most once per day; the first cycle prunes immediately.
      const nowForPrune = Date.now();
      if (nowForPrune - lastSnapshotPruneAt > SNAPSHOT_PRUNE_INTERVAL_MS) {
        lastSnapshotPruneAt = nowForPrune;
        const cutoff = nowForPrune - config.snapshotRetentionDays * 86_400_000;
        const pruned = yield* db.pruneSnapshots(cutoff).pipe(Effect.orElseSucceed(() => 0));
        if (pruned > 0) {
          console.info("[snapshot-retention] Pruned old pool snapshots", {
            pruned,
            retentionDays: config.snapshotRetentionDays,
          });
        }
      }
      // Report engine status to the Beam Cloud API after every scan cycle.
      // PnL is the aggregate UNREALIZED figure across tracked positions and
      // INCLUDES claimed fees + claimed rewards (which live on PositionRecord, not
      // the reduced PositionSnapshot), matching the canonical unrealized-PnL
      // formula in engine/pnl.ts. Forked fire-and-forget so a transient report
      // never blocks the cycle.
      {
        const positionRows = Array.from(trackedPositions.values());
        let pnl = 0;
        for (const p of positionRows) {
          pnl +=
            p.currentValueUsd +
            p.cumulativeFeesClaimedUsd +
            p.cumulativeRewardsClaimedUsd -
            p.depositedUsd;
        }
        const positionsValueUsd = positionRows.reduce((sum, p) => sum + p.currentValueUsd, 0);
        const equityUsd = lastWalletBalanceUsd + positionsValueUsd;
        const statusSnapshot = buildOperatorStatus({
          source: "cloud",
          running: true,
          version: getCurrentVersion(),
          dbPath: process.env.SQLITE_DB_PATH ?? null,
          uptimeMs: Date.now() - programStartTime,
          scanCount,
          lastCycleAt: Date.now(),
          portfolio: portfolioStatusFromPositions(positionRows, lastWalletBalanceUsd),
          positions: positionStatusesFromRecords(positionRows, new Map()),
          decisions: cycle.decisions.map((decision) => ({
            timestamp: Date.now(),
            cycleId: cycle.cycleId,
            poolAddress: decision.poolAddress,
            action: decision.action,
            confidence: decision.confidence,
            reasoning: decision.reasoning,
            executed: false,
            paperTrading: config.paperTrading,
            error: null,
          })),
        });
        yield* Effect.forkChild(
          postEngineStatus(
            "running",
            trackedPositions.size,
            pnl,
            cycle.decisions.map((d) => ({
              poolAddress: d.poolAddress,
              action: d.action,
              confidence: d.confidence,
              reasoning: d.reasoning,
              // Decisions are pre-execution records; the snapshot's position
              // count reflects what actually executed.
              executed: false,
            })),
            // Portfolio ledger: one row per tracked position, so the deployed
            // operator surface (API /portfolio, Telegram /portfolio) serves the
            // same trade-level P&L the local DB shows. Replaced wholesale every
            // cycle; the report stores it inside the snapshot's details JSON.
            positionRows.map((p) => ({
              id: p.positionId,
              poolAddress: p.poolAddress,
              side: p.paperExitedAt != null || p.closedAt != null ? "closed" : "open",
              depositedUsd: p.depositedUsd,
              valueUsd: p.currentValueUsd,
              // Closed positions carry realized P&L (exit value - entry); open
              // ones report the current unrealized mark (matches the aggregate
              // `pnl` above, which includes claimed fees + rewards).
              pnlUsd:
                p.realizedPnlUsd ??
                p.currentValueUsd +
                  p.cumulativeFeesClaimedUsd +
                  p.cumulativeRewardsClaimedUsd -
                  p.depositedUsd,
              feesUsd: p.cumulativeFeesClaimedUsd,
              openedAt: p.timestamp,
              exitedAt: p.paperExitedAt ?? p.closedAt,
            })),
            // Wallet equity = cash + position marks (the compounding baseline).
            equityUsd,
            // Hard-floor peak — the operator surface shows equity vs peak.
            challengePeakEquityUsd > 0 ? challengePeakEquityUsd : undefined,
            statusSnapshot,
          ),
        ).pipe(Effect.asVoid);
      }
      scanCount += 1;
      yield* maybeSendAgentCheckin("periodic").pipe(Effect.ignore);
      yield* refreshAgentState();
    });

  const { runScanCycle } = createScanCycle({
    config,
    db,
    adapter,
    getScanCount: () => scanCount,
    getPoolsToScan: () => poolsToScan,
    resetCoreDataFailures: () => {
      coreDataFailuresThisCycle = 0;
    },
    setClosedPositions: (positions) => {
      closedPositionsThisCycle = positions;
    },
    resetPositionValues: () => {
      positionValuesThisCycle = null;
    },
    resetExecutionFailures: () => {
      executionFailuresThisCycle = 0;
    },
    getConsecutiveExecutionFailures: () => consecutiveExecutionFailures,
    setConsecutiveExecutionFailures: (value) => {
      consecutiveExecutionFailures = value;
    },
    refreshAutonomousCandidates,
    refreshFallenAngelCandidates,
    refreshHarvestBook,
    refreshMarketUniverse,
    rebuildPoolsToScan,
    processSettlementPhase,
    resolveCycleExecutionFailuresPause,
    refreshCycleWallet,
    hydrateChallengePeak,
    hydrateChallengeCooldowns,
    hydrateChallengeFirstSeen,
    hydrateChallengeRotations,
    refreshCycleSolBudget,
    logWalletComposition,
    runPoolScanLoop,
    runRedeployAndDecay,
    pruneAndReportCycle,
  });

  // ─── Agent check-ins ────────────────────────────────────────────────────────

  const buildAgentCheckin = (
    trigger: AgentRuntimeCheckin["trigger"],
  ): Effect.Effect<AgentRuntimeCheckin, Error> =>
    Effect.gen(function* () {
      const recentDecisions = yield* audit
        .getRecentDecisions(20)
        .pipe(Effect.orElseSucceed(() => []));
      const warnings = config.agentCheckinIncludeHistory
        ? yield* memory
            .getRelevantContext("recent warnings", 10)
            .pipe(Effect.orElseSucceed(() => []))
        : [];
      const positions = Array.from(trackedPositions.values())
        .sort((a, b) => b.currentValueUsd - a.currentValueUsd)
        .slice(0, config.agentCheckinMaxPositions);
      const positionsValueUsd = positions.reduce((sum, p) => sum + p.currentValueUsd, 0);
      const unrealizedPnlUsd = positions.reduce(
        (sum, p) => sum + (p.currentValueUsd - p.depositedUsd),
        0,
      );
      const totalValueUsd = lastWalletBalanceUsd + positionsValueUsd;
      const now = Date.now();
      return {
        // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
        type: "checkin" as const,
        trigger,
        timestamp: now,
        portfolio: {
          totalValueUsd,
          unrealizedPnlUsd,
          realizedPnlUsd: 0,
          openPositions: trackedPositions.size,
          maxPositions: config.maxOpenPositions,
        },
        positions: positions.map((p) => ({
          pool: p.poolAddress,
          tokenX: p.tokenXSymbol,
          tokenY: p.tokenYSymbol,
          valueUsd: p.currentValueUsd,
          depositedUsd: p.depositedUsd,
          pnlUsd: p.currentValueUsd - p.depositedUsd,
          activeBinId: p.activeBinId,
          lowerBinId: p.lowerBinId,
          upperBinId: p.upperBinId,
          hoursHeld: (now - p.timestamp) / 3_600_000,
          lastAction: p.lastRebalanceAt > p.timestamp ? "REBALANCE" : "ENTER",
          lastActionAt: p.lastRebalanceAt > p.timestamp ? p.lastRebalanceAt : p.timestamp,
        })),
        recentDecisions: recentDecisions.slice(0, 10).map((d) => ({
          action: d.action,
          confidence: d.confidence,
          pool: d.poolAddress,
          timestamp: d.timestamp,
          reasoning: d.reasoning,
        })),
        warnings: warnings.slice(0, 10).map((w) => ({
          category: w.category,
          content: w.content,
        })),
        market: {
          nativePriceUsd: config.nativePriceUsd,
          gasEstimateNative: config.rebalanceGasCostNative,
          scanCount,
          uptimeMs: now - programStartTime,
        },
      };
    });

  const maybeSendAgentCheckin = (
    trigger: AgentRuntimeCheckin["trigger"],
  ): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      if (!config.agentiveMode) return;
      if (trigger === "periodic") {
        const since = Date.now() - lastAgentCheckinAt;
        if (lastAgentCheckinAt > 0 && since < config.agentCheckinIntervalMs) return;
      } else if (!config.agentCheckinOnEvents) {
        return;
      }
      const checkin = yield* buildAgentCheckin(trigger);
      yield* agent.sendCheckin(checkin).pipe(Effect.ignore);
      lastAgentCheckinAt = Date.now();
    });

  const sendAgentAlert = (
    severity: AgentRuntimeAlert["severity"],
    category: AgentRuntimeAlert["category"],
    message: string,
    ctx: { pool: PoolState; metrics: PoolMetrics; position: PositionRecord | undefined },
  ): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      if (!config.agentiveMode) return;
      const position = ctx.position
        ? {
            depositedUsd: ctx.position.depositedUsd,
            currentValueUsd: ctx.position.currentValueUsd,
            pnlUsd: ctx.position.currentValueUsd - ctx.position.depositedUsd,
            activeBinId: ctx.position.activeBinId,
            lowerBinId: ctx.position.lowerBinId,
            upperBinId: ctx.position.upperBinId,
          }
        : undefined;
      const alert: AgentRuntimeAlert = {
        type: "alert",
        timestamp: Date.now(),
        severity,
        category,
        pool: ctx.pool.address,
        tokenPair: `${ctx.pool.tokenXSymbol}/${ctx.pool.tokenYSymbol}`,
        message,
        metrics: {
          tvlUsd: ctx.pool.tvlUsd,
          feeIlRatio: ctx.metrics.feeIlRatio,
          volumeAuthenticity: ctx.metrics.volumeAuthenticity,
          binUtilization: ctx.metrics.binUtilization,
          tvlVelocity: ctx.metrics.tvlVelocity,
        },
        ...(position ? { position } : {}),
      };
      yield* agent.sendAlert(alert).pipe(Effect.ignore);
    });

  const proposalBackoff = new Map<string, ProposalBackoff>();
  const proposalCircuitBreakers = new Map<string, ProposalCircuitBreaker>();
  const vetoWarningThrottle = new Map<string, number>();
  const getPoolCircuitBreaker = (poolAddress: string): ProposalCircuitBreaker => {
    let breaker = proposalCircuitBreakers.get(poolAddress);
    if (!breaker) {
      breaker = new ProposalCircuitBreaker({
        failureThreshold: config.agentProposalCircuitBreakerThreshold,
        cooldownMs: config.agentProposalCircuitBreakerCooldownMs,
      });
      proposalCircuitBreakers.set(poolAddress, breaker);
    }
    return breaker;
  };

  const findPendingProposal = (
    proposals: ReadonlyArray<AgentProposal>,
    poolAddress: string,
    mode: AgentProposalMode,
    staleMs: number,
    now: number,
  ): AgentProposal | undefined => {
    for (let i = proposals.length - 1; i >= 0; i--) {
      const p = proposals[i];
      if (!p) continue;
      if (p.poolAddress !== poolAddress) continue;
      if (isProposalStale(p, staleMs, now)) continue;
      if (mode === "supervised") {
        if (p.status === "approved") return p;
      } else {
        if (p.status === "pending" || p.status === "approved") return p;
      }
    }
    return undefined;
  };

  const isAgentProposal = (value: AgentDecision | null): value is AgentProposal =>
    value !== null && "proposalId" in value && "source" in value && "status" in value;

  // ─── Per-pool evaluation ───────────────────────────────────────────────────

  const evaluatePool = (
    poolAddress: string,
    cycle: AgentCycle,
    idleRedeployCandidates: IdleRedeployCandidate[],
    executedExitPools: Set<string>,
    prefetched?: { state: PoolState; bins: BinArray | null },
  ): Effect.Effect<ReadonlyArray<AgentDecision>, Error, never> =>
    Effect.gen(function* () {
      const cycleId = cycle.cycleId;

      const ensureFirstSeenStage = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (!poolFirstSeenAt.has(poolAddress)) {
            poolFirstSeenAt.set(poolAddress, Date.now());
            // Persist: the 6h launch-rug age gate reads this map, and an
            // in-memory-only clock means every restart resets it to "now" —
            // silently blocking every ENTER for 6h after each reboot (the
            // pool-age gate rejects with no audit record, so it looked like
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            // "no signal"). Same metadata-store pattern as the loss cooldowns.
            yield* db
              .setMetadata(
                "challenge_pool_first_seen",
                JSON.stringify(Object.fromEntries(poolFirstSeenAt)),
              )
              .pipe(Effect.ignore);
          }
        });
      yield* ensureFirstSeenStage();

      const fetchPoolStage = (): Effect.Effect<
        { readonly rawPool: PoolState; readonly binArray: BinArray },
        Error
      > =>
        Effect.gen(function* () {
          const rawPool =
            prefetched !== undefined ? prefetched.state : yield* adapter.getPoolState(poolAddress);
          const binArray =
            prefetched !== undefined && prefetched.bins !== null
              ? prefetched.bins
              : yield* adapter.getBinArray(poolAddress);
          pushBinHistory(poolAddress, rawPool.activeBinId);
          return { rawPool, binArray };
        });
      const fetched = yield* fetchPoolStage();
      const rawPool = fetched.rawPool;
      const binArray = fetched.binArray;

      // Real pool stats, resolved datapi (primary) > geckoterminal (secondary)
      // > the adapter's fabricated heuristic (last-resort safety net). The
      // chosen source is tagged onto the pool so the volume/fee gates skip
      // Real pool stats, resolved krystal (primary — MEASURED on-chain fee
      // income, verified vs raw v4 Swap events) > geckoterminal (secondary —
      // real volume, modeled fees) > the adapter's fabricated heuristic
      // (last-resort safety net). The chosen source is tagged onto the pool so
      // the volume/fee gates skip heuristic fiction instead of acting on it.
      // The gecko fee rate is the pool's binStep-derived base fee applied to
      // REAL gecko volume (gecko's own pool_fee_percentage is null for every
      // CL pool — see gecko-terminal-service.ts). Data-API-exclusive safety
      // signals are never sourced from gecko/krystal: they stay null and the
      // screener fails open on null.
      const resolveStatsStage = (rawPool: PoolState): Effect.Effect<PoolState, Error> =>
        Effect.gen(function* () {
          const krystalStats =
            config.krystalEnabled !== false ? yield* krystal.getPoolStats(poolAddress) : null;
          // Krystal 403s from datacenter IPs (Cloudflare), so DefiLlama is the
          // measured-fee tier behind it: measured fee income + volume + TVL for
          // Base Uniswap v3 pools, with the pool-integrity checks living in the
          // service (unique pair+tier row, TVL cross-check, v3-only).
          // Opt-in (`=== true`, not `!== false`) so test fixtures that omit the
          // field never touch the network; loadConfig defaults it to true.
          const defiLlamaStats =
            krystalStats === null && config.defillamaEnabled === true
              ? yield* Effect.promise(() =>
                  getDefiLlamaPoolStats(
                    {
                      poolAddress,
                      tokenX: rawPool.tokenX,
                      tokenY: rawPool.tokenY,
                      tickSpacing: rawPool.binStep,
                    },
                    { endpoint: config.defillamaEndpoint },
                  ),
                ).pipe(Effect.orElseSucceed(() => null))
              : null;
          const geckoStats =
            krystalStats === null &&
            defiLlamaStats === null &&
            config.geckoTerminalEnabled !== false
              ? yield* gecko.getPoolStats(poolAddress, 0.0025 + rawPool.binStep / 10_000)
              : null;
          if (krystalStats !== null) return enrichPoolFromKrystal(rawPool, krystalStats);
          if (defiLlamaStats !== null) return enrichPoolFromDefiLlama(rawPool, defiLlamaStats);
          if (geckoStats !== null) return enrichPoolFromGecko(rawPool, geckoStats);
          return rawPool;
        });
      const pool = yield* resolveStatsStage(rawPool);

      // Launch-rug age clock: a pool with MEASURED 24h fees is by definition
      // older than 24h — backdate its first-seen so the 6h age gate doesn't
      // block established book pools after every restart (first-seen was
      // in-memory-only and reset on reboot, silently blocking all ENTERs).
      const backdateLaunchRugStage = (pool: PoolState): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (
            config.challengeMode === true &&
            pool.statsSource === "krystal" &&
            (pool.fees24hUsd ?? 0) > 0 &&
            poolFirstSeenAt.get(poolAddress) !== undefined &&
            Date.now() - (poolFirstSeenAt.get(poolAddress) ?? Date.now()) <
              (config.challengeMinPoolAgeMs ?? 6 * 3_600_000)
          ) {
            poolFirstSeenAt.set(poolAddress, Date.now() - 26 * 3_600_000);
            yield* db
              .setMetadata(
                "challenge_pool_first_seen",
                JSON.stringify(Object.fromEntries(poolFirstSeenAt)),
              )
              .pipe(Effect.ignore);
          }
        });
      yield* backdateLaunchRugStage(pool);

      // TVL velocity + IL price-drift need a previous reference point, so the
      const snapshotStage = (
        pool: PoolState,
      ): Effect.Effect<
        {
          readonly previousSnapshots: ReadonlyArray<PoolSnapshot>;
          readonly previousSnapshot: PoolSnapshot | undefined;
          readonly w15Signals: DepegLiquiditySignals;
          readonly feedDeadTvlRead: boolean;
        },
        Error
      > =>
        Effect.gen(function* () {
          const snapshotTimestamp = snapshotBucketTimestamp(pool.timestamp);
          const previousSnapshots = yield* db
            .getSnapshots(
              poolAddress,
              snapshotTimestamp - PREVIOUS_SNAPSHOT_WINDOW_MS,
              snapshotTimestamp - 1,
            )
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<PoolSnapshot>));
          const previousSnapshot =
            previousSnapshots.length > 0
              ? previousSnapshots[previousSnapshots.length - 1]
              : undefined;
          const w15Signals = detectDepegAndLiquidityDrain(pool, previousSnapshots, config);
          // Feed-outage gate: a dead Krystal read (symbol flip or TVL collapse
          // with zero volume/fees) must not poison the snapshot baseline nor
          // feed the TVL-drop EXIT — HOLD on last-good instead.
          const feedDeadTvlRead =
            previousSnapshot !== undefined &&
            isFeedDeadTvlRead({
              tvlUsd: pool.tvlUsd,
              prevTvlUsd: previousSnapshot.tvlUsd,
              volume24hUsd: pool.volume24hUsd,
              fees24hUsd: pool.fees24hUsd,
              tokenXSymbol: pool.tokenXSymbol,
              tokenYSymbol: pool.tokenYSymbol,
              prevTokenXSymbol: previousSnapshot.tokenXSymbol,
              prevTokenYSymbol: previousSnapshot.tokenYSymbol,
            });
          if (feedDeadTvlRead) {
            logger.warn("Feed-dead TVL read — keeping last-good snapshot, skipping EXIT input", {
              pool: poolAddress,
              tvlUsd: pool.tvlUsd,
              prevTvlUsd: previousSnapshot.tvlUsd,
            });
          }

          // Persist a snapshot every cycle (both paper and live): TVL velocity and
          // the TVL-drop EXIT are dead code without per-cycle history. The full
          // bin-array detail is only stored under ENABLE_SNAPSHOT_CAPTURE (paper)
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          // as before; routine rows stay lightweight.
          if (!feedDeadTvlRead) {
            yield* db
              .saveSnapshot({
                poolAddress,
                timestamp: snapshotTimestamp,
                activeBinId: pool.activeBinId,
                tvlUsd: pool.tvlUsd,
                volume24hUsd: pool.volume24hUsd,
                fees24hUsd: pool.fees24hUsd,
                apr: pool.apr,
                currentPrice: pool.currentPrice,
                binStep: pool.binStep,
                tokenXAddress: pool.tokenX,
                tokenYAddress: pool.tokenY,
                tokenXDecimals: pool.tokenXDecimals,
                tokenYDecimals: pool.tokenYDecimals,
                tokenXPriceUsd: pool.tokenXPriceUsd,
                tokenYPriceUsd: pool.tokenYPriceUsd,
                statsSource: pool.statsSource,
                drawdown24h: pool.drawdown24h ?? null,
                tokenXSymbol: pool.tokenXSymbol,
                tokenYSymbol: pool.tokenYSymbol,
                binArray:
                  config.enableSnapshotCapture && config.paperTrading
                    ? { ...binArray, binStep: pool.binStep }
                    : {
                        lowerBinId: binArray.lowerBinId,
                        upperBinId: binArray.upperBinId,
                        bins: [],
                        activeBinId: binArray.activeBinId,
                        binStep: pool.binStep,
                        reservesKnown: binArray.reservesKnown,
                      },
              })
              .pipe(
                Effect.catch((err) => {
                  console.warn("Snapshot save failed", { pool: poolAddress, err });
                  return Effect.void;
                }),
              );
          }
          return { previousSnapshots, previousSnapshot, w15Signals, feedDeadTvlRead };
        });
      const snapshots = yield* snapshotStage(pool);
      const previousSnapshots = snapshots.previousSnapshots;
      const previousSnapshot = snapshots.previousSnapshot;
      const w15Signals = snapshots.w15Signals;

      // Safety screening (fail-closed on positive signals, fail-open on
      // transport errors):
      // 1. Meteora Data API flags: is_blacklisted, freeze_authority_disabled.
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // 2. On-chain mint accounts: mint authority doubles as the documented
      //    deployer fallback for the deployer blacklist.
      // 3. Token + deployer blacklist (deterministic local gate): a loaded
      //    blacklist hit rejects the pool BEFORE the network-dependent
      //    token-risk overlay consult; only unexpected transport/IO errors
      //    are swallowed.
      // 4. Freeze authority screening: a freeze-enabled untrusted leg is
      //    adjudicated by the lazy Jupiter/Data-API token-risk overlay.
      const recordSafetyWarning = (content: string) =>
        memory.upsert({ category: "warning", content, poolAddress }).pipe(Effect.ignore);

      const rejectForSafety = (reason: string): Effect.Effect<ReadonlyArray<AgentDecision>> =>
        Effect.gen(function* () {
          logger.warn("Pool rejected by safety screening", { pool: poolAddress, reason });
          // AN ENTER-ONLY REJECTION MUST NOT ORPHAN HELD POSITIONS. The safety
          // stages below run before the per-position EXIT phase, so returning
          // here skipped stop-loss / trailing / dust / time exits entirely for
          // any pool that had a position open. Observed cost: a post-entry
          // token-risk flip left a $130 position unmanaged until it went to
          // $0 (−100%, 588 min) because no stop was ever evaluated.
          // Rejection still blocks ENTER; it no longer suppresses EXIT.
          const held = positionsForPool(trackedPositions, poolAddress);
          for (const pos of held) {
            if (pos.depositedUsd > 0) {
              // Re-mark from the pool price first: the sync stage that normally
              // refreshes currentValueUsd runs AFTER these halts, so the in-memory
              // mark would otherwise be stale and the stop would compare against
              // an old value.
              const fresh = estimatePositionValue(pos, pool);
              if (Number.isFinite(fresh) && fresh >= 0) pos.currentValueUsd = fresh;
              const lossPct = (pos.currentValueUsd - pos.depositedUsd) / pos.depositedUsd;
              const breached = lossPct < -config.stopLossPct;
              const breaches = breached ? (stopLossBreachCount.get(pos.positionId) ?? 0) + 1 : 0;
              if (breached) stopLossBreachCount.set(pos.positionId, breaches);
              else stopLossBreachCount.delete(pos.positionId);
              if (breached && breaches >= config.trailingStopConfirmCycles) {
                yield* audit
                  .recordDecision({
                    timestamp: Date.now(),
                    cycleId,
                    poolAddress,
                    action: "EXIT",
                    confidence: 1,
                    reasoning: `Stop-loss on safety-halted pool: position loss ${(Math.abs(lossPct) * 100).toFixed(1)}% exceeds ${(config.stopLossPct * 100).toFixed(0)}% — capital protection exit (${reason})`,
                    riskResult: { approved: true, reason: "stop-loss capital protection" },
                    executed: false,
                    paperTrading: config.paperTrading,
                  })
                  .pipe(Effect.ignore);
                yield* recordSafetyWarning(
                  `Stop-loss EXIT on safety-halted pool ${poolAddress}: ${(Math.abs(lossPct) * 100).toFixed(1)}% loss (${reason})`,
                );
                return [
                  {
                    action: "EXIT" as const,
                    poolAddress,
                    positionId: pos.positionId,
                    confidence: 1,
                    reasoning: `Stop-loss: position loss ${(Math.abs(lossPct) * 100).toFixed(1)}% exceeds ${(config.stopLossPct * 100).toFixed(0)}% (${breaches}/${config.trailingStopConfirmCycles} cycles) — capital protection exit on a safety-halted pool`,
                  },
                ];
              }
            }
          }
          yield* audit
            .recordDecision({
              timestamp: Date.now(),
              cycleId,
              poolAddress,
              action: "HOLD",
              confidence: 0,
              reasoning: `[safety] ${reason}`,
              riskResult: { approved: false, reason: `[safety] ${reason}` },
              executed: false,
              paperTrading: config.paperTrading,
            })
            .pipe(Effect.ignore);
          yield* recordSafetyWarning(`Safety screening rejected ${poolAddress}: ${reason}`);
          return [];
        });

      const fetchAuthorities = (mint: string) =>
        adapter.getMintAuthorities(mint).pipe(
          Effect.catch((err) => {
            logger.warn(
              "Mint authority fetch failed — skipping on-chain authority screening (fail-open)",
              { pool: poolAddress, mint, err: String(err) },
            );
            return Effect.succeed(null);
          }),
        );
      const [authX, authY] = yield* Effect.all([
        fetchAuthorities(pool.tokenX),
        fetchAuthorities(pool.tokenY),
      ]);

      // Deterministic local rejection precedes any network lookup: a pool
      // whose token or deployer is already in the loaded blacklist rejects
      // here, without consuming the token-risk overlay's fetch budget/timeout.
      const checkBlacklistStage = (
        pool: PoolState,
        authX: { mintAuthority: string | null; freezeAuthority: string | null } | null,
        authY: { mintAuthority: string | null; freezeAuthority: string | null } | null,
      ): Effect.Effect<ReadonlyArray<AgentDecision> | null, Error> =>
        Effect.gen(function* () {
          const blacklistRejection = yield* blacklist
            .checkPool(
              poolAddress,
              pool.tokenX,
              pool.tokenY,
              authX?.mintAuthority ?? undefined,
              authY?.mintAuthority ?? undefined,
            )
            .pipe(
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              Effect.as(null as string | null),
              Effect.catchIf(
                (err): err is BlacklistError => err instanceof BlacklistError,
                (err) => Effect.succeed(err.message),
              ),
              Effect.catch((err) => {
                logger.warn("Blacklist check failed — proceeding (fail-open)", {
                  pool: poolAddress,
                  err: String(err),
                });
                return Effect.succeed(null);
              }),
            );
          if (blacklistRejection !== null) {
            return yield* rejectForSafety(blacklistRejection);
          }
          return null;
        });
      const blacklistHalt = yield* checkBlacklistStage(pool, authX, authY);
      if (blacklistHalt !== null) return blacklistHalt;

      // EVM token-risk (rule 4): honeypot / transfer-tax / owner-control /
      // upgradability probes for non-allowlisted legs. Stablecoins and the
      // native gas token are trusted; everything else is assessed (cached per
      // token for the refresh window). A "reject" verdict is a hard rejection
      // — high fees never override a failed safety gate. Probe failures fail
      // WARN (advisory), matching the token-risk overlay's fail-open posture:
      // the deterministic blacklist above stays the fail-closed layer.
      const checkTokenRiskStage = (
        pool: PoolState,
      ): Effect.Effect<ReadonlyArray<AgentDecision> | null, Error> =>
        Effect.gen(function* () {
          for (const mint of [pool.tokenX, pool.tokenY]) {
            // Empty/malformed mint (e.g. unresolved v4 id) — skip probe fail-open;
            // do not hard-reject the pool on a missing address.
            if (!mint || mint.length < 42) {
              logger.warn("EVM token-risk skipped — missing mint on pool leg", {
                pool: poolAddress,
                mintLen: mint?.length ?? 0,
              });
              continue;
            }
            if (mint === NATIVE_MINT || isTrustedMint(mint, config.stablecoinMints)) continue;
            const prober = getTokenRiskProber();
            if (prober === null) continue; // no RPC configured — advisory skip
            let verdict = tokenRiskCache.get(mint);
            if (verdict === undefined) {
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              const report = yield* Effect.tryPromise(() => prober.assess(mint as Address)).pipe(
                Effect.catch((err) =>
                  Effect.succeed({
                    // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                    verdict: "warn" as TokenRiskVerdict,
                    reason: `probe failed (${String(err).slice(0, 120)})`,
                  }),
                ),
              );
              verdict = report.verdict;
              tokenRiskCache.set(mint, verdict);
              logger.info("EVM token-risk assessed", {
                mint: mint.slice(0, 10),
                verdict,
                reason: "reason" in report ? report.reason : undefined,
              });
            }
            if (verdict === "reject") {
              return yield* rejectForSafety(
                `EVM token-risk rejection: ${mint} (honeypot/tax/owner/upgradable probe)`,
              );
            }
          }
          return null;
        });
      const tokenRiskHalt = yield* checkTokenRiskStage(pool);
      if (tokenRiskHalt !== null) return tokenRiskHalt;

      // Per-leg trust exemption: a freeze-enabled leg is exempt when its mint is
      // on the trusted stablecoin allowlist (STABLECOIN_MINTS). The pool is
      // rejected only when a NON-trusted leg has freeze authority enabled. Data
      // API blacklisting above stays fail-closed — the allowlist never exempts it.
      const adjudicateFreezeLegs = (
        pool: PoolState,
        untrustedFreezeX: boolean,
        untrustedFreezeY: boolean,
      ): Effect.Effect<ReadonlyArray<AgentDecision> | null, Error> =>
        Effect.gen(function* () {
          // Token-risk overlay (Wave 18): smart detection for UNTRUSTED
          // freeze-enabled legs. LAZY — Jupiter is consulted only when the
          // overlay is enabled (jupiterTokenRiskEnabled !== false) AND an
          // untrusted leg is freeze-enabled. Each flagged leg is adjudicated
          // (isSus is checked BEFORE any exemption — a Jupiter-flagged token is
          // rejected even if the Data API or Jupiter marks it verified, so one
          // spoofed positive cannot cancel the only hard reject):
          //   (a) Jupiter isSus → hard reject (aggregated RugCheck+Blockaid),
          //   (b) Data API is_verified → exempt,
          //   (c) Jupiter isVerified → pass via the overlay,
          //   (d) otherwise the leg is unknown → smart-screening or strict reject.
          // Trusted mints were already exempted above, so this only sees untrusted
          // legs. Every branch logs its provenance; signals are never fabricated.
          type LegStatus = "datapiVerified" | "sus" | "jupiterVerified" | "unknown";
          const riskByMint: ReadonlyMap<string, TokenRiskSignal> =
            config.jupiterTokenRiskEnabled !== false
              ? yield* Effect.promise(() => consultTokenRisks([pool.tokenX, pool.tokenY], config))
              : new Map<string, TokenRiskSignal>();

          const classifyLeg = (
            flagged: boolean,
            datapiVerified: boolean,
            mint: string,
          ): LegStatus | null => {
            if (!flagged) return null;
            // isSus is checked BEFORE any exemption: a Jupiter-flagged token is
            // rejected even if the Data API marks it verified — one spoofed
            // positive must not cancel the only hard reject.
            const signal = riskByMint.get(mint);
            if (signal?.isSus === true) return "sus";
            if (datapiVerified) return "datapiVerified";
            if (signal?.isVerified === true) return "jupiterVerified";
            return "unknown";
          };

          const flaggedLegs: Array<{ symbol: string; mint: string; status: LegStatus }> = [];
          const legXStatus = classifyLeg(untrustedFreezeX, false, pool.tokenX);
          if (legXStatus !== null) {
            flaggedLegs.push({ symbol: pool.tokenXSymbol, mint: pool.tokenX, status: legXStatus });
          }
          const legYStatus = classifyLeg(untrustedFreezeY, false, pool.tokenY);
          if (legYStatus !== null) {
            flaggedLegs.push({ symbol: pool.tokenYSymbol, mint: pool.tokenY, status: legYStatus });
          }
          const describe = (legs: ReadonlyArray<{ symbol: string; mint: string }>): string =>
            legs.map((leg) => `${leg.symbol} (${leg.mint})`).join(" and ");

          const susLegs = flaggedLegs.filter((leg) => leg.status === "sus");
          if (susLegs.length > 0) {
            return yield* rejectForSafety(
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              `Jupiter token audit flags ${describe(susLegs)} as suspicious (isSus) with freeze authority enabled`,
            );
          }

          for (const leg of flaggedLegs) {
            if (leg.status === "datapiVerified") {
              logger.warn("Freeze authority exempted via Data API verification", {
                pool: poolAddress,
                token: `${leg.symbol} (${leg.mint})`,
              });
              yield* recordSafetyWarning(
                `${leg.symbol} (${leg.mint}) is a verified token (Meteora Data API) with freeze authority — exempted`,
              );
            } else if (leg.status === "jupiterVerified") {
              logger.warn("Freeze authority passed via Jupiter verification", {
                pool: poolAddress,
                token: `${leg.symbol} (${leg.mint})`,
              });
              yield* recordSafetyWarning(
                `${leg.symbol} (${leg.mint}) is a Jupiter Verified token with freeze authority — passed by risk overlay`,
              );
            }
          }

          const unknownLegs = flaggedLegs.filter((leg) => leg.status === "unknown");
          if (unknownLegs.length > 0) {
            if (config.freezeSmartScreening === true) {
              // Smart screening: pass the untrusted freeze-enabled pool through to
              // the quality pipeline (pre-filters / confidence / risk gates remain
              // the backstop). No rejected [safety] HOLD audit — the pool genuinely
              // continues processing.
              logger.warn("Freeze authority passed to quality pipeline (smart screening)", {
                pool: poolAddress,
                freezeEnabled: describe(unknownLegs),
              });
              yield* recordSafetyWarning(
                `Freeze authority enabled on ${describe(unknownLegs)} for ${poolAddress}; FREEZE_SMART_SCREENING active — quality pipeline decides`,
              );
            } else {
              return yield* rejectForSafety(
                `Freeze authority enabled on ${describe(unknownLegs)}; add trusted stablecoin mints to STABLECOIN_MINTS to exempt, or set FREEZE_SMART_SCREENING=true`,
              );
            }
          }
          return null;
        });
      const checkFreezeStage = (
        pool: PoolState,
        authX: { mintAuthority: string | null; freezeAuthority: string | null } | null,
        authY: { mintAuthority: string | null; freezeAuthority: string | null } | null,
      ): Effect.Effect<ReadonlyArray<AgentDecision> | null, Error> =>
        Effect.gen(function* () {
          const freezeEnabledX = isFreezeEnabled(authX);
          const freezeEnabledY = isFreezeEnabled(authY);
          const trustedX = isTrustedMint(pool.tokenX, config.stablecoinMints);
          const trustedY = isTrustedMint(pool.tokenY, config.stablecoinMints);
          const untrustedFreezeX = freezeEnabledX && !trustedX;
          const untrustedFreezeY = freezeEnabledY && !trustedY;
          if (!freezeEnabledX && !freezeEnabledY) return null;
          if (!untrustedFreezeX && !untrustedFreezeY) {
            // Every freeze-enabled leg is a trusted stablecoin — exempt.
            const exempted = [
              freezeEnabledX && trustedX ? `${pool.tokenXSymbol} (${pool.tokenX})` : null,
              freezeEnabledY && trustedY ? `${pool.tokenYSymbol} (${pool.tokenY})` : null,
            ]
              .filter((s) => s !== null)
              .join(" and ");
            logger.info("Freeze authority exempted via trusted stablecoin allowlist", {
              pool: poolAddress,
              exempted,
            });
            return null;
          }
          return yield* adjudicateFreezeLegs(pool, untrustedFreezeX, untrustedFreezeY);
        });
      const freezeHalt = yield* checkFreezeStage(pool, authX, authY);
      if (freezeHalt !== null) return freezeHalt;

      const metricsStage = (
        pool: PoolState,
        binArray: BinArray,
        previousSnapshot: PoolSnapshot | undefined,
        feedDeadTvlRead: boolean,
      ): Effect.Effect<
        | { readonly halt: ReadonlyArray<AgentDecision> }
        | {
            readonly halt: null;
            readonly metrics: PoolMetrics;
            readonly feeIlRatio: number;
            readonly volumeAuth: number;
            readonly tvlVelocity: number;
            readonly binUtilization: number;
            readonly hasRecentWarning: boolean;
            readonly warnings: ReadonlyArray<MemoryEntry>;
            readonly poolPositions: PositionRecord[];
            readonly preFilterPassed: boolean;
          },
        Error
      > =>
        Effect.gen(function* () {
          // Feed-dead reads carry last-good baseline protection: pin velocity to
          // 0 so the TVL-drop EXIT cannot fire on a dead feed (snapshot write
          // already skipped — baseline stays clean).
          const baselineTvlUsd = feedDeadTvlRead ? pool.tvlUsd : (previousSnapshot?.tvlUsd ?? 0);
          const metrics = strategy.computeMetrics(
            pool,
            binArray,
            baselineTvlUsd,
            previousSnapshot
              ? {
                  previousPrice: previousSnapshot.currentPrice,
                  previousTimestamp: previousSnapshot.timestamp,
                }
              : undefined,
          );

          if (
            !metrics.volumeAuthenticityKnown ||
            !metrics.binUtilizationKnown ||
            !metrics.feeIlRatioKnown
          ) {
            logger.warn("Metric data unavailable — skipping the affected gates for this pool", {
              pool: poolAddress,
              volumeAuthenticityKnown: metrics.volumeAuthenticityKnown,
              binUtilizationKnown: metrics.binUtilizationKnown,
              feeIlRatioKnown: metrics.feeIlRatioKnown,
            });
          }

          // ── Per-position tracking ───────────────────────────────────────────
          // Resolve holdings BEFORE the ENTER pre-filter: a held pool that fails
          // TVL/volume/bin gates must still run EXIT/REBALANCE/HOLD (otherwise
          // open positions go unmanaged — seen when CHALLENGE_MODE/.env raised
          // thresholds and the mid-USDC canary hit "Pool failed pre-filter").
          const poolPositions = positionsForPool(trackedPositions, poolAddress).sort(
            (a, b) => a.timestamp - b.timestamp || a.positionId.localeCompare(b.positionId),
          );

          const preFilterPassed = strategy.passesPreFilter(
            pool,
            metrics.volumeAuthenticity,
            metrics.binUtilization,
            config.minPoolTvlUsd,
            evolvedThresholds.volumeAuthThreshold,
            evolvedThresholds.minBinUtilization,
            metrics.volumeAuthenticityKnown,
            metrics.binUtilizationKnown,
          );
          // Pre-filter is an ENTER admission gate only.
          if (!preFilterPassed && poolPositions.length === 0) {
            console.debug("Pool failed pre-filter", { pool: poolAddress });
            return { halt: [] as ReadonlyArray<AgentDecision> };
          }

          // Check memory for warnings
          const warnings = yield* memory
            .getRelevantContext(`warnings for pool ${poolAddress}`, 3, poolAddress)
            .pipe(Effect.orElseSucceed(() => []));
          const hasRecentWarning = warnings.some(
            (w) => w.category === "warning" && w.createdAt > Date.now() - 7 * 24 * 60 * 60 * 1000,
          );

          return {
            halt: null,
            metrics,
            feeIlRatio: metrics.feeIlRatio,
            volumeAuth: metrics.volumeAuthenticity,
            tvlVelocity: metrics.tvlVelocity,
            binUtilization: metrics.binUtilization,
            hasRecentWarning,
            warnings,
            poolPositions,
            preFilterPassed,
          };
        });
      const measured = yield* metricsStage(
        pool,
        binArray,
        previousSnapshot,
        snapshots.feedDeadTvlRead,
      );
      if (measured.halt !== null) return measured.halt;
      const metrics = measured.metrics;

      // Decision rules
      const feeIlRatio = measured.feeIlRatio;
      const volumeAuth = measured.volumeAuth;
      const tvlVelocity = measured.tvlVelocity;
      const binUtilization = measured.binUtilization;
      const hasRecentWarning = measured.hasRecentWarning;
      const warnings = measured.warnings;
      let poolPositions = measured.poolPositions;
      const preFilterPassed = measured.preFilterPassed;

      // OOR tracking must run before EXIT conditions so that out-of-range
      // cycle counts accumulate even when fee/IL triggers an EXIT.
      const syncOorTrackingStage = (pool: PoolState): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          for (const pos of poolPositions) {
            const inRange =
              pool.activeBinId >= pos.lowerBinId && pool.activeBinId <= pos.upperBinId;
            if (!inRange) {
              if (pos.outOfRangeSince === null) {
                pos.outOfRangeSince = Date.now();
                yield* alertSvc.sendAlert({
                  type: "position_out_of_range",
                  severity: "critical",
                  message:
                    `Position ${pos.positionId} out of range on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ` +
                    `active bin ${pool.activeBinId} is outside [${pos.lowerBinId}, ${pos.upperBinId}] — fees stopped accruing`,
                  poolAddress,
                  positionId: pos.positionId,
                  data: {
                    activeBinId: pool.activeBinId,
                    lowerBinId: pos.lowerBinId,
                    upperBinId: pos.upperBinId,
                  },
                });
              }
              pos.oorCycleCount++;
            } else {
              pos.outOfRangeSince = null;
              pos.oorCycleCount = 0;
              // Range-consumption warning: alert once per cooldown when the active
              // bin has drifted ≥80% toward an edge of the position range.
              const halfWidth = (pos.upperBinId - pos.lowerBinId) / 2;
              if (halfWidth > 0) {
                const rangeCenter = (pos.lowerBinId + pos.upperBinId) / 2;
                const consumedPct = Math.abs(pool.activeBinId - rangeCenter) / halfWidth;
                if (consumedPct >= 0.8) {
                  yield* alertSvc.sendAlert({
                    type: "range_warning",
                    severity: "warning",
                    message:
                      `Range ${(consumedPct * 100).toFixed(0)}% consumed on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ` +
                      `active bin ${pool.activeBinId} nearing edge of [${pos.lowerBinId}, ${pos.upperBinId}]`,
                    poolAddress,
                    positionId: pos.positionId,
                    data: {
                      activeBinId: pool.activeBinId,
                      lowerBinId: pos.lowerBinId,
                      upperBinId: pos.upperBinId,
                      consumedPct,
                    },
                  });
                }
              }
            }
          }
        });
      yield* syncOorTrackingStage(pool);

      // Per-cycle external-close reconcile: one position fetch per pool,
      // matched per position pubkey so a sibling's external close only
      // removes its own record.
      const reconcileExternalClosesStage = (
        poolPositions: PositionRecord[],
      ): Effect.Effect<PositionRecord[], Error> =>
        Effect.gen(function* () {
          if (adapter.hasWallet() && poolPositions.some((p) => p.positionPubKey !== null)) {
            const walletAddress = adapter.getWalletAddress();
            if (walletAddress) {
              const onChainPositions = yield* adapter.getPositions(poolAddress, walletAddress).pipe(
                Effect.catch((err) => {
                  console.error("Per-cycle reconcile: failed to fetch positions — skipping", {
                    pool: poolAddress,
                    err: String(err),
                  });
                  return Effect.succeed(null);
                }),
              );
              if (onChainPositions !== null) {
                const survivors: PositionRecord[] = [];
                for (const pos of poolPositions) {
                  if (
                    pos.positionPubKey &&
                    !onChainPositions.some((p) => p.id === pos.positionPubKey)
                  ) {
                    console.warn(
                      `Per-cycle reconcile: position ${pos.positionId} on ${poolAddress} no longer on-chain — removing from tracking`,
                    );
                    trackedPositions.delete(pos.positionId);
                    yield* persist(
                      `deletePosition ${pos.positionId}`,
                      db.deletePosition(pos.positionId),
                    );
                    yield* memory
                      .upsert({
                        category: "warning",
                        content: `Position ${pos.positionId} on ${poolAddress} was closed externally during this cycle. Removed from tracking.`,
                        poolAddress,
                      })
                      .pipe(Effect.ignore);
                  } else {
                    survivors.push(pos);
                  }
                }
                return survivors;
              }
            }
          }
          return poolPositions;
        });
      poolPositions = yield* reconcileExternalClosesStage(poolPositions);

      const volatilityStage = (
        pool: PoolState,
        previousSnapshots: ReadonlyArray<PoolSnapshot>,
      ): Effect.Effect<
        {
          readonly recentBins: number[];
          readonly volatilityBins: number[];
          readonly volatilityStddev: number;
          readonly rangeHalfWidth: number;
          readonly challengeRotation: ChallengePoolSignals["rotation"];
          readonly challengeAvgYieldPerDayPct: ChallengePoolSignals["avgYieldPerDayPct"];
          readonly netDriftBins: number;
        },
        Error
      > =>
        Effect.gen(function* () {
          const recentBins = binHistory.get(poolAddress) ?? [];
          const volatilityLookback = Math.max(2, config.volatilityLookbackSnapshots);
          const volatilityBins =
            recentBins.length > volatilityLookback
              ? recentBins.slice(recentBins.length - volatilityLookback)
              : recentBins;
          const volatilityStddev = computeBinVolatilityStddev(volatilityBins);

          // Wave 9: resolve the entry/rebalance range half-width once per
          // pool-cycle — static baseline (ENTRY_RANGE_HALF_WIDTH_BINS or the
          // binStep tier), scaled by σ when VOLATILITY_ADAPTIVE_RANGES is on.
          // σ=0 (cold start, <2 snapshots) yields the bounded baseline.
          let rangeHalfWidth = resolveRangeHalfWidth({
            binStep: pool.binStep,
            configuredBaseHalfWidth: config.entryRangeHalfWidthBins,
            adaptiveEnabled: config.volatilityAdaptiveRanges,
            volatilityStddev,
            maxFullRangeBins: config.maxRebalanceRangeBins,
          });

          // Challenge mode: when Krystal's measured priceVolatility is available,
          // size the range from it (k·σ log-width) instead of bin-history —
          // the volatility signal is the harvest strategy's range control.
          // Challenge drawdown gate: the measured 24h drawdown (Krystal) is the
          // dominant risk term on meme harvest pools — a held position on a
          // crashing pool must exit in THIS cycle, not wait for the trailing stop.
          const challengeSignals = resolveChallengeSignals({
            challengeMode: config.challengeMode,
            pool,
            previousSnapshots,
            rangeVolK: config.challengeRangeVolK,
            drawdownExitPct: config.challengeDrawdownExitPct,
          });
          // Use the volatility-sized width for ENTER/REBALANCE when present.
          if (challengeSignals.rangeHalfWidthOverride !== null) {
            rangeHalfWidth = challengeSignals.rangeHalfWidthOverride;
          }
          // Fee-Truth range floor: the evaluated half-width must still span at
          // least ENTRY_MIN_RANGE_PCT (default 20%) FULL price range. Convert the
          // pct floor to binStep-aligned ticks (round up so the guarantee holds).
          {
            const halfWidthPct = 1.0001 ** (rangeHalfWidth * pool.binStep) - 1;
            const flooredHalfWidthPct = applyMinRangePct(
              halfWidthPct,
              config.entryMinRangePct ?? 0.2,
            );
            if (flooredHalfWidthPct > halfWidthPct) {
              rangeHalfWidth = Math.max(
                rangeHalfWidth,
                Math.ceil(Math.log1p(flooredHalfWidthPct) / Math.log(1.0001) / pool.binStep),
              );
            }
          }

          // Recent-bin drift shared by the entry-mode resolution and the
          // idle-redeploy capture (identical expression the mode path used inline).
          const netDriftBins =
            recentBins.length >= 2 ? recentBins[recentBins.length - 1]! - recentBins[0]! : 0;
          return {
            recentBins,
            volatilityBins,
            volatilityStddev,
            rangeHalfWidth,
            challengeRotation: challengeSignals.rotation,
            challengeAvgYieldPerDayPct: challengeSignals.avgYieldPerDayPct,
            netDriftBins,
          };
        });
      const vol = yield* volatilityStage(pool, previousSnapshots);
      const recentBins = vol.recentBins;
      const volatilityBins = vol.volatilityBins;
      const volatilityStddev = vol.volatilityStddev;
      const rangeHalfWidth = vol.rangeHalfWidth;
      const challengeRotation = vol.challengeRotation;
      const challengeAvgYieldPerDayPct = vol.challengeAvgYieldPerDayPct;
      const netDriftBins = vol.netDriftBins;

      // Value estimation per position (feeds the trailing stop and the
      // REBALANCE gas gate); OOR counters above are persisted by the same save.
      //
      // PRIMARY mark: the real on-chain position value (adapter reads the
      // position's actual X/Y bin holdings and prices them — captures genuine
      // IL). FALLBACK: the HODL-anchored mark (price revaluation of the
      // recorded entry legs) or, when entry legs are unknown, the cost basis.
      // The old bin-drift heuristic is gone: it fabricated 10-40% drawdowns
      // from sub-1% price moves, so the trailing stop fired every cycle and
      // churned positions open/closed with ~zero realized P&L (live
      // deployments saw 340+ positions in 2.5 weeks and −$218 of churn).
      // getPositionValueUsd is optional in the service contract (test mocks)
      // and never fails — null falls through to the price-anchored mark.
      const syncPositionValuesStage = (pool: PoolState): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          const resolvePositionMark = (pos: PositionRecord): Effect.Effect<number | null, Error> =>
            Effect.gen(function* () {
              if (pos.positionPubKey == null) return null;
              if (
                positionValuesThisCycle !== null &&
                positionValuesThisCycle.has(pos.positionPubKey)
              ) {
                return positionValuesThisCycle.get(pos.positionPubKey) ?? null;
              }
              if (adapter.getPositionValueUsd != null) {
                return yield* adapter
                  .getPositionValueUsd(poolAddress, pos.positionPubKey)
                  .pipe(Effect.orElseSucceed(() => null));
              }
              return null;
            });
          // Paper notional-fee accrual (parity with live): a paper position
          // never claims on-chain, so accrue its proportional share of the
          // pool's real 24h fees while the active bin sits in range. Do NOT
          // touch currentValueUsd: unrealized PnL already sums claimed fees
          // (pnl.ts), so crediting the value column too would double-add.
          // Trusted sources are MEASURED fee data only: the Data API AND
          // Krystal (on-chain Swap-event fees — the challenge mode's primary
          // stats source; excluding it meant challenge paper positions booked
          // $0 fees forever and the simulator measured nothing but IL).
          // Gecko fees are a binStep base-rate MODEL on real volume
          // (pool_fee_percentage is null for every CL pool) and heuristic fees
          // are fabricated — accrue from neither.
          const accruePaperFees = (
            pos: PositionRecord,
            pool: PoolState,
          ): Effect.Effect<void, Error> =>
            Effect.gen(function* () {
              if (!shouldAccruePaperFees(config.paperTrading, pos.positionPubKey, pool.statsSource))
                return;
              const now = Date.now();
              const lastAccrualAt = paperFeeAccrualAt.get(pos.positionId);
              paperFeeAccrualAt.set(pos.positionId, now);
              const deltaFeesUsd = computePaperFeeAccrualUsd({
                fees24hUsd: pool.fees24hUsd,
                tvlUsd: pool.tvlUsd,
                depositedUsd: pos.depositedUsd,
                activeBinId: pool.activeBinId,
                lowerBinId: pos.lowerBinId,
                upperBinId: pos.upperBinId,
                firstCycle: lastAccrualAt == null,
                elapsedMs: lastAccrualAt == null ? 0 : now - lastAccrualAt,
                scanIntervalMs: config.scanIntervalMs,
              });
              if (deltaFeesUsd > 0) {
                pos.cumulativeFeesClaimedUsd += deltaFeesUsd;
                yield* db
                  .savePositionEvent({
                    id: randomUUID(),
                    poolAddress,
                    positionPubKey: pos.positionPubKey,
                    positionId: pos.positionId,
                    event: "CLAIM",
                    valueUsd: deltaFeesUsd,
                    feesUsd: deltaFeesUsd,
                    price: pool.currentPrice,
                    metadata: { kind: "paper_accrual" },
                    createdAt: now,
                  })
                  .pipe(Effect.ignore);
              }
            });
          for (const pos of poolPositions) {
            const realMark = yield* resolvePositionMark(pos);
            // Explicit null check (not `??`): the adapter contract returns null
            // when the mark is unavailable, never 0 — a genuine 0-valued position
            // is real data (dust) and must not silently fall back to the
            // price-anchored mark.
            const estimatedValue = realMark !== null ? realMark : estimatePositionValue(pos, pool);
            pos.currentValueUsd = estimatedValue;
            // Frozen-feed detection: count consecutive cycles where the mark has
            // not moved at all. A dead feed reports a constant value, so no stop
            // can ever see a drawdown (observed: 3 distinct prices across a
            // 588-minute hold that ended at -100%). Tracked but not acted on
            // here — the EXIT decision belongs to the phase below.
            if (estimatedValue > 0) {
              const prior = frozenMarkState.get(pos.positionId);
              if (prior === undefined || Math.abs(prior.lastMark - estimatedValue) > 1e-9) {
                frozenMarkState.set(pos.positionId, { lastMark: estimatedValue, cycles: 0 });
              } else {
                prior.cycles++;
              }
            }
            const highest = pos.highestValueUsd ?? pos.depositedUsd;
            if (estimatedValue > highest) {
              pos.highestValueUsd = estimatedValue;
            }
            yield* accruePaperFees(pos, pool);
            yield* persist(`savePosition ${pos.positionId}`, db.savePosition(pos));
          }
        });
      yield* syncPositionValuesStage(pool);

      // ── Phase 1: EXIT evaluation per position ───────────────────────────
      // Pool-level degradation (TVL drop, fake volume, low fee/IL) exits
      // every position on the pool; the trailing stop is per position.
      const rawDecisions: AgentDecision[] = [];
      let poolExitFired = false;

      const runExitPhase = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (w15Signals.depeg || w15Signals.liquidityDrain) {
            const w15Alert = describeW15Alert(w15Signals);
            yield* alertSvc.sendAlert({
              type: w15Alert.type,
              severity: "critical",
              message: `Fast EXIT signal on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ${w15Alert.reasons}`,
              poolAddress,
              data: { ...w15Signals },
            });
          }

          const dispatchExitBranchSideEffect = (
            outcome: PositionExitBranchOutcome,
            pos: PositionRecord,
          ): Effect.Effect<void, Error> =>
            Effect.gen(function* () {
              if (outcome.ilAlert !== null) {
                yield* alertSvc.sendAlert({
                  type: "il_dominance",
                  severity: "critical",
                  message: outcome.ilAlert.message,
                  poolAddress,
                  positionId: pos.positionId,
                  data: {
                    ilUsd: outcome.ilAlert.ilUsd,
                    hodlValueUsd: outcome.ilAlert.hodlValueUsd,
                    feesClaimedUsd: outcome.ilAlert.feesClaimedUsd,
                  },
                });
              }
              if (outcome.memoryWarning !== null && !poolExitFired) {
                yield* memory
                  .upsert({
                    category: "warning",
                    content: outcome.memoryWarning,
                    poolAddress,
                  })
                  .pipe(Effect.ignore);
              }
              if (outcome.agentAlert !== null) {
                yield* sendAgentAlert(
                  outcome.agentAlert.severity,
                  outcome.agentAlert.category,
                  outcome.agentAlert.message,
                  { pool, metrics, position: pos },
                );
              }
            });

          for (const pos of poolPositions) {
            // Challenge drawdown gate FIRST: a held position on a pool whose
            // measured 24h drawdown breached the exit threshold closes this cycle
            // (capital protection on meme harvest pools — the dominant loss term
            // is token decay, not fees). There is no 'halve' tier: a range-tighten
            // rebalance does not de-risk dollars, just pays friction into a
            // falling range — the strategy errs to capital protection.
            let decision: AgentDecision | null = buildChallengeRotationExit(
              challengeRotation,
              poolAddress,
              pos.positionId,
            );

            // Strategy table: the first non-null branch wins. Priority order
            // matches the legacy else-if chain (fallen-angel lifecycle > W15
            // fast EXIT > IL dominance > pool degradation).
            if (decision === null) {
              const exitBranches: Array<() => PositionExitBranchOutcome | null> = [
                () => {
                  const lifecycle = evaluateExitFallenAngel({
                    fallenAngelEnabled: config.fallenAngelEnabled === true,
                    positionMode: pos.positionMode,
                    tpLadderJson: pos.tpLadderJson,
                    invalidationStopPrice: pos.invalidationStopPrice,
                    currentPrice: pool.currentPrice,
                  });
                  if (lifecycle === null) return null;
                  return {
                    decision: {
                      action: "EXIT",
                      poolAddress,
                      positionId: pos.positionId,
                      confidence: 1,
                      reasoning: lifecycle.reasoning,
                    },
                    ...noExitSideEffects,
                  };
                },
                () => {
                  // Brand-new positions: ignore liquidity-drain alone for 30m —
                  // free-RPC stats collapses look like drains right after mint
                  // (live Base canary #5944897 exited ~3m in-range on a flake).
                  // Stablecoin depeg still fires immediately.
                  const ageMs = Date.now() - pos.timestamp;
                  if (
                    w15Signals.liquidityDrain !== null &&
                    w15Signals.depeg === null &&
                    ageMs < 30 * 60_000
                  ) {
                    return null;
                  }
                  return buildW15ExitOutcome(w15Signals, poolAddress, pos.positionId);
                },
                () =>
                  buildIlDominanceOutcome({
                    ilProtectionEnabled: config.ilProtectionEnabled === true,
                    outOfRangeSince: pos.outOfRangeSince,
                    entryAmountXUsd: pos.entryAmountXUsd,
                    entryAmountYUsd: pos.entryAmountYUsd,
                    entryPriceUsd: pos.entryPriceUsd,
                    currentValueUsd: pos.currentValueUsd,
                    cumulativeFeesClaimedUsd: pos.cumulativeFeesClaimedUsd,
                    currentPrice: pool.currentPrice,
                    dominanceFactor: config.ilDominanceExitFactor,
                    minUsd: config.ilDominanceMinUsd,
                    poolAddress,
                    positionId: pos.positionId,
                    tokenXSymbol: pool.tokenXSymbol,
                    tokenYSymbol: pool.tokenYSymbol,
                  }),
                () =>
                  buildPoolDegradationOutcome({
                    dustExitUsd: config.dustExitUsd,
                    currentValueUsd: pos.currentValueUsd,
                    tvlVelocity,
                    tvlDropExitPct: config.tvlDropExitPct,
                    volumeAuthenticityKnown: metrics.volumeAuthenticityKnown,
                    volumeAuthenticity: volumeAuth,
                    volumeAuthThreshold: evolvedThresholds.volumeAuthThreshold,
                    feeIlRatioKnown: metrics.feeIlRatioKnown,
                    feeIlRatio,
                    poolAddress,
                    positionId: pos.positionId,
                    tokenXSymbol: pool.tokenXSymbol,
                    tokenYSymbol: pool.tokenYSymbol,
                  }),
              ];
              for (const runBranch of exitBranches) {
                const outcome = runBranch();
                if (outcome !== null) {
                  decision = outcome.decision;
                  yield* dispatchExitBranchSideEffect(outcome, pos);
                  break;
                }
              }
            }

            // Frozen-feed EXIT: a mark that has not changed for many consecutive
            // cycles is not a position that is flat, it is a position whose price
            // feed died. Every drawdown-based stop reads that constant mark, so
            // without this the position is unmanaged until it settles at zero.
            // Exiting on a dead feed is the capital-preserving choice; the alert
            // says why so it is not mistaken for a strategy signal.
            const applyExitFrozenFeed = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (decision || pos.depositedUsd <= 0) return;
                const state = frozenMarkState.get(pos.positionId);
                if (state === undefined || state.cycles < FROZEN_MARK_MAX_CYCLES) return;
                decision = {
                  action: "EXIT",
                  poolAddress,
                  positionId: pos.positionId,
                  confidence: 1,
                  reasoning: `Frozen price feed: mark unchanged at $${state.lastMark.toFixed(2)} for ${state.cycles} consecutive cycles — exiting rather than holding an unpriceable position`,
                };
                yield* sendAgentAlert(
                  "critical",
                  "frozen_feed",
                  `Frozen price feed on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: mark stuck at $${state.lastMark.toFixed(2)} for ${state.cycles} cycles — capital protection exit`,
                  { pool, metrics, position: pos },
                );
              });
            yield* applyExitFrozenFeed();

            // Hard stop-loss (in-range capital floor): entry-based and independent
            // of the trailing stop's peak. The trailing stop only protects peak
            // profits, so an in-range adverse move needs its own deterministic
            // EXIT. Fires for any position with a real deposit whose mark has
            // fallen below entry − STOP_LOSS_PCT, regardless of out-of-range state.
            // Shares the trailing stop's #153 confirm-cycles debounce so a single
            // noisy snapshot read cannot churn a position out.
            const applyExitHardStop = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (!decision && pos.depositedUsd > 0) {
                  const lossPct = (pos.currentValueUsd - pos.depositedUsd) / pos.depositedUsd;
                  const breached = lossPct < -config.stopLossPct;
                  const breaches = breached
                    ? (stopLossBreachCount.get(pos.positionId) ?? 0) + 1
                    : 0;
                  if (breached) stopLossBreachCount.set(pos.positionId, breaches);
                  else stopLossBreachCount.delete(pos.positionId);
                  if (breached && breaches >= config.trailingStopConfirmCycles) {
                    decision = {
                      action: "EXIT",
                      poolAddress,
                      positionId: pos.positionId,
                      confidence: 1,
                      reasoning: `Stop-loss: position loss ${(Math.abs(lossPct) * 100).toFixed(1)}% exceeds ${(config.stopLossPct * 100).toFixed(0)}% (${breaches}/${config.trailingStopConfirmCycles} cycles) — capital protection exit`,
                    };
                    yield* sendAgentAlert(
                      "critical",
                      "stop_loss",
                      `Stop-loss triggered on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: position loss ${(Math.abs(lossPct) * 100).toFixed(1)}% ($${(pos.currentValueUsd - pos.depositedUsd).toFixed(2)}) exceeds ${(config.stopLossPct * 100).toFixed(0)}% (confirmed ${breaches} cycles)`,
                      { pool, metrics, position: pos },
                    );
                  }
                }
              });
            yield* applyExitHardStop();

            // Trailing exit (profit protection)
            const applyExitTrailingStop = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (!decision) {
                  const estimatedValue = pos.currentValueUsd;
                  const highest = pos.highestValueUsd ?? pos.depositedUsd;
                  const drawdown = highest > 0 ? (highest - estimatedValue) / highest : 0;
                  const breached = drawdown > config.trailingStopPct;
                  const breaches = breached
                    ? (trailingStopBreachCount.get(pos.positionId) ?? 0) + 1
                    : 0;
                  if (breached) trailingStopBreachCount.set(pos.positionId, breaches);
                  else trailingStopBreachCount.delete(pos.positionId);
                  // #153: a single noisy snapshot (unstable tracked-peak/value) must
                  // not fire EXIT — require the breach to persist across consecutive
                  // cycles so phantom triggers churn into nothing instead of EXITs.
                  if (breached && breaches >= config.trailingStopConfirmCycles) {
                    decision = {
                      action: "EXIT",
                      poolAddress,
                      positionId: pos.positionId,
                      confidence: 0.8,
                      reasoning: `Trailing stop: value dropped ${(drawdown * 100).toFixed(1)}% from peak $${highest.toFixed(2)} (${breaches}/${config.trailingStopConfirmCycles} cycles)`,
                    };
                    yield* sendAgentAlert(
                      "critical",
                      "trailing_stop",
                      `Trailing stop triggered on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: value dropped ${(drawdown * 100).toFixed(1)}% from peak $${highest.toFixed(2)} (confirmed ${breaches} cycles)`,
                      { pool, metrics, position: pos },
                    );
                  } else if (!breached) {
                    // Only a genuinely non-breaching cycle emits the large-pnl warning;
                    // a breached-but-unconfirmed cycle is on the path to a trailing-stop
                    // EXIT and the confirmed critical alert — no warning spam first.
                    const pnlPct =
                      pos.depositedUsd > 0
                        ? (estimatedValue - pos.depositedUsd) / pos.depositedUsd
                        : 0;
                    if (pnlPct < -0.15) {
                      yield* sendAgentAlert(
                        "warning",
                        "large_pnl_swing",
                        `Large unrealized loss on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ${(pnlPct * 100).toFixed(1)}% ($${(estimatedValue - pos.depositedUsd).toFixed(2)})`,
                        { pool, metrics, position: pos },
                      );
                    }
                  }
                }
              });
            yield* applyExitTrailingStop();

            if (decision) {
              rawDecisions.push(decision);
              if (decision.action === "EXIT") poolExitFired = true;
            }
          }
        });
      yield* runExitPhase();

      const resolveExitCooldown = (
        exitDecision: AgentDecision,
        position: PositionRecord | undefined,
      ): Effect.Effect<
        {
          poolAddress: string;
          cooldownUntil: number;
          reason: string;
          consecutiveOorExits: number;
        } | null,
        Error
      > =>
        Effect.gen(function* () {
          if (exitDecision.action !== "EXIT") return null;

          const existingCooldown = yield* db
            .getPoolCooldown(poolAddress)
            .pipe(Effect.orElseSucceed(() => null));
          const existingOorCount = existingCooldown?.consecutiveOorExits ?? 0;
          const isOorExit =
            exitDecision.reasoning.includes("volatility") ||
            (position &&
              position.oorCycleCount >= config.oorGracePeriodCycles &&
              position.oorCycleCount > 0);
          const isLowYieldExit =
            exitDecision.reasoning.includes("Fee/IL ratio") ||
            exitDecision.reasoning.includes("Volume authenticity");
          const isRotationExit = exitDecision.reasoning.includes("[challenge-rotation]");

          if (isOorExit) {
            const newOorCount = existingOorCount + 1;
            const cooldownDuration = computeCooldownForExit({
              trigger: "oor",
              consecutiveOorExits: existingOorCount,
              config,
              feeDensityPerDay: null,
            });
            const cooldownUntil = Date.now() + cooldownDuration;
            const hours = (cooldownDuration / 3_600_000).toFixed(1);
            console.info(
              `[cooldown] Pool ${poolAddress} on cooldown for ${hours}h — OOR exit #${newOorCount}`,
            );
            return {
              poolAddress,
              cooldownUntil,
              reason: `OOR exit (#${newOorCount})`,
              consecutiveOorExits: newOorCount,
            };
          } else if (isLowYieldExit) {
            // Fee density is trusted ONLY from the Data API (the only source
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            // of measured per-pool fees — same precedent as the paper fee
            // accrual gate above). Gecko fees are a binStep base-rate MODEL
            // on real volume and heuristic fees are fabricated, so by repo
            // convention modeled/fabricated numbers get no gate vote: only
            // datapi feeds the density scaling, everything else passes null
            // and keeps the static legacy duration. Deliberately NOT
            // isMeasuredStatsSource(), which would admit gecko.
            const feeDensityPerDay =
              pool.statsSource === "datapi" &&
              pool.tvlUsd > 0 &&
              Number.isFinite(pool.fees24hUsd) &&
              pool.fees24hUsd >= 0
                ? pool.fees24hUsd / pool.tvlUsd
                : null;
            const cooldownDuration = computeCooldownForExit({
              trigger: "low-yield",
              consecutiveOorExits: existingOorCount,
              config,
              feeDensityPerDay,
            });
            const cooldownUntil = Date.now() + cooldownDuration;
            const hours = (cooldownDuration / 3_600_000).toFixed(1);
            console.info(
              `[cooldown] Pool ${poolAddress} on cooldown for ${hours}h — low yield exit`,
            );
            return {
              poolAddress,
              cooldownUntil,
              reason: `Low yield exit`,
              consecutiveOorExits: 0,
            };
          } else if (isRotationExit) {
            // Challenge-rotation exits (drawdown or yield decay) previously set
            // no cooldown, so the noisy yield-decay signal churned the same pool
            // out and back in within ~1 minute (95/103 same-pool re-entries
            // inside 1h on the observed book). A short rotation cooldown breaks
            // that flip-flop while keeping the compounding rotation cadence.
            const cooldownDuration = config.rotationCooldownMs;
            const cooldownUntil = Date.now() + cooldownDuration;
            console.info(
              `[cooldown] Pool ${poolAddress} on cooldown for ${(cooldownDuration / 60_000).toFixed(0)}m — challenge rotation exit`,
            );
            return {
              poolAddress,
              cooldownUntil,
              reason: "Challenge rotation exit",
              consecutiveOorExits: 0,
            };
          }
          return null;
        });

      // Single persist point happened per position above (OOR + value updates).
      // The wallet value was reconciled once at the top of this cycle; reuse it
      // here so every pool in the cycle shares one consistent figure for the
      // risk/sizing context (a transient read already degraded at cycle top and
      // never fails an individual pool).
      const walletBalanceUsd = lastWalletBalanceUsd;

      // Portfolio value = wallet + open positions (mirrors refreshAgentState).
      // Using the wallet alone shrinks the drawdown/allocation/size gates as
      // positions grow, tightening risk limits exactly when capital is deployed.
      const openPositions = Array.from(trackedPositions.values()).map(toRiskPosition);
      const portfolioValueUsd =
        walletBalanceUsd + openPositions.reduce((sum, p) => sum + p.currentValueUsd, 0);
      const dayStart = new Date(Date.now()).setUTCHours(0, 0, 0, 0);
      const dayKey = new Date(dayStart).toISOString().slice(0, 10);
      const closedToday = closedPositionsThisCycle;
      const realizedTodayUsd = closedToday.reduce(
        (sum, position) =>
          position.closedAt !== null &&
          position.closedAt >= dayStart &&
          position.realizedPnlUsd !== null
            ? sum + position.realizedPnlUsd
            : sum,
        0,
      );
      const dayRolledOver = dailyBaselineDay !== dayKey;
      const rolloverDayBaselineStage = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (dayRolledOver) {
            dailyBaselineDay = dayKey;
            dailyBaselineEquityUsd = portfolioValueUsd - realizedTodayUsd;
            yield* persistDailyEquityBaseline(db, dailyBaselineScope, {
              day: dailyBaselineDay,
              equityUsd: dailyBaselineEquityUsd,
            });
          }
          const dailyEquityUsd = portfolioValueUsd;
          dailyDrawdownPct =
            dailyBaselineEquityUsd > 0 && dailyEquityUsd < dailyBaselineEquityUsd
              ? ((dailyBaselineEquityUsd - dailyEquityUsd) / dailyBaselineEquityUsd) * 100
              : 0;
        });
      yield* rolloverDayBaselineStage();
      // Issue #148: a latched daily_drawdown pause must not outlive the
      // condition that raised it. The daily baseline re-seeds on rollover but
      // the pause itself only cleared via `beam resume` — auto-resolve it
      // mode-aware so a fresh-day baseline (or a recovered drawdown) does not
      // leave the agent silently paused. The trigger block below re-arms it
      // when the recomputed drawdown still breaches the threshold.
      // core_data_unavailable had NO auto-resolver — a transient 2-cycle
      // feed outage (Krystal/RPC blip) latched the pause permanently and only
      // `beam resume` cleared it, silently pausing the agent for days even
      // after the feed recovered (observed 2026-08-15/16: latched 10:09,
      // unresolved through the next day). The consecutive counter resets to 0
      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
      // on any cycle where the feed recovers, so resolve as soon as the
      // current counter is below the 2-failure breach threshold. The arm
      // block below re-latches only on a genuine new breach.
      const autoResolvePausesStage = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (
            autonomousExecution &&
            activeSafetyPause !== null &&
            activeSafetyPause.resolvedAt === null &&
            activeSafetyPause.reason === "daily_drawdown" &&
            shouldAutoResolveDailyDrawdownPause({
              mode: autonomousExecution.mode,
              dailyDrawdownPct,
              maxDailyDrawdownPct: config.maxDailyDrawdownPct,
              dayRolledOver,
            })
          ) {
            activeSafetyPause = { ...activeSafetyPause, resolvedAt: Date.now() };
            yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
          }
          if (
            autonomousExecution &&
            activeSafetyPause !== null &&
            activeSafetyPause.resolvedAt === null &&
            activeSafetyPause.reason === "core_data_unavailable" &&
            consecutiveCoreDataFailures < 2
          ) {
            activeSafetyPause = { ...activeSafetyPause, resolvedAt: Date.now() };
            yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
          }
        });
      yield* autoResolvePausesStage();
      const armDrawdownPauseStage = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (
            autonomousExecution &&
            activeSafetyPause?.resolvedAt !== null &&
            config.maxDailyDrawdownPct > 0 &&
            dailyDrawdownPct >= config.maxDailyDrawdownPct
          ) {
            activeSafetyPause = {
              walletAddress: autonomousExecution.walletAddress,
              agentInstanceId: autonomousExecution.agentInstanceId,
              reason: "daily_drawdown",
              triggeredAt: Date.now(),
              resolvedAt: null,
            };
            yield* db.saveSafetyPause(activeSafetyPause).pipe(Effect.ignore);
          }
        });
      yield* armDrawdownPauseStage();
      const recentPnlUsd = openPositions.reduce((sum, pos) => sum + pos.unrealizedPnlUsd, 0);
      const recoveryLookback = Math.max(2, config.oorRecoveryLookbackCycles);
      // F4: slice the history to the configured recovery lookback window.
      // The full ring buffer is sized to hold at least
      // max(volatilityLookbackSnapshots, oorRecoveryLookbackCycles); volatility
      // uses the full buffer while recovery slices to its own window.
      const recoveryBins =
        recentBins.length > recoveryLookback
          ? recentBins.slice(recentBins.length - recoveryLookback)
          : recentBins;

      // ── Phase 2: REBALANCE / HOLD per surviving position ────────────────
      const runRebalancePhase = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          const decidedPositionIds = new Set(
            rawDecisions.map((d) => d.positionId).filter((id): id is string => id !== undefined),
          );
          const highVol = isHighVolatility(volatilityStddev, config.volatilityExitStddev);

          // Wave 9: adaptive mode replaces the binary high-vol widening with
          // the continuous σ-scaled width; disabled keeps the legacy behavior.
          const resolveRebalanceRange = (): BinRange => {
            const recommended = config.volatilityAdaptiveRanges
              ? strategy.recommendBinRange(pool.activeBinId, pool.binStep, rangeHalfWidth)
              : highVol
                ? recommendBinRangeForVolatility(
                    pool.activeBinId,
                    pool.binStep,
                    true,
                    config.volatilityWideHalfWidthBins,
                    config.entryRangeHalfWidthBins > 0 ? config.entryRangeHalfWidthBins : undefined,
                  )
                : strategy.recommendBinRange(pool.activeBinId, pool.binStep, rangeHalfWidth);
            // Asymmetric bias: bullish → wider upper (+15%/-8% skew), bearish → opposite
            // ponytail: one check, 0 = symmetric (default) so existing tests unchanged
            let asymmetricRecommended = recommended;
            const asym = config.entryRangeAsymmetry ?? 0;
            if (asym !== 0) {
              const half = Math.round((recommended.upperBinId - recommended.lowerBinId) / 2);
              asymmetricRecommended = recommendAsymmetricBinRange(
                pool.activeBinId,
                pool.binStep,
                half,
                asym,
              );
            }
            // Fee-Truth range floor: a rebalanced range must still span at least
            return floorRangeToMinPct(
              pool.activeBinId,
              pool.binStep,
              asymmetricRecommended.lowerBinId,
              asymmetricRecommended.upperBinId,
              config.entryMinRangePct ?? 0.2,
            );
          };

          // Simulation-first: paper mode uses the pool-level heuristic. Live
          // mode uses the same heuristic with the real rebalance gas cost
          // until a real on-chain atomic-rebalance simulation is implemented
          // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
          // (reserved as adapter.simulateRebalance).
          const simulateRebalanceBenefit = (
            pos: PositionRecord,
            range: { readonly lowerBinId: number; readonly upperBinId: number },
          ) => {
            if (config.paperTrading) {
              return estimatePaperRebalanceBenefit({
                fees24hUsd: pool.fees24hUsd,
                newLowerBinId: range.lowerBinId,
                newUpperBinId: range.upperBinId,
              });
            }
            if (pos.positionPubKey) {
              return estimateLiveRebalanceBenefit({
                fees24hUsd: pool.fees24hUsd,
                newLowerBinId: range.lowerBinId,
                newUpperBinId: range.upperBinId,
                rebalanceGasCostUsd: config.rebalanceGasCostNative * config.nativePriceUsd,
              });
            }
            return null;
          };

          const recordVolExit = (
            pos: PositionRecord,
            driftPct: number,
          ): Effect.Effect<void, Error> =>
            Effect.gen(function* () {
              console.info(
                `[vol-gate] EXITING ${poolAddress} (${pos.positionId}) — high volatility (stddev=${volatilityStddev.toFixed(2)}, threshold=${config.volatilityExitStddev}). Drift=${(driftPct * 100).toFixed(0)}%`,
              );
              if (!poolExitFired) {
                yield* memory
                  .upsert({
                    category: "warning",
                    content: `Volatility-gate EXIT for ${poolAddress}: stddev=${volatilityStddev.toFixed(2)} over ${volatilityBins.length} snapshots`,
                    poolAddress,
                  })
                  .pipe(Effect.ignore);
              }
              yield* sendAgentAlert(
                "warning",
                "high_volatility",
                `High volatility exit on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: σ=${volatilityStddev.toFixed(2)}, drift=${(driftPct * 100).toFixed(0)}%`,
                { pool, metrics, position: pos },
              );
            });

          const recordRebalanceHold = (hold: RebalanceHoldDecision): Effect.Effect<void, Error> =>
            Effect.gen(function* () {
              if (hold.kind === "gas") {
                console.info(
                  `[gas-gate] Holding ${poolAddress} — ${hold.reason} (gas=$${hold.gasCostUsd.toFixed(2)}, threshold=$${hold.feesThresholdUsd.toFixed(2)})`,
                );
                yield* memory
                  .upsert({
                    category: "warning",
                    content: `Gas-aware rebalance gate held ${poolAddress}: ${hold.reason}`,
                    poolAddress,
                  })
                  .pipe(Effect.ignore);
                yield* audit
                  .recordDecision({
                    timestamp: Date.now(),
                    cycleId,
                    poolAddress,
                    action: "HOLD",
                    confidence: 0,
                    reasoning: `[gas-gate] ${hold.reason}`,
                    metrics,
                    riskResult: { approved: false, reason: `[gas-gate] ${hold.reason}` },
                    executed: false,
                    paperTrading: config.paperTrading,
                  })
                  .pipe(Effect.ignore);
              } else {
                console.info(
                  `[recovery-gate] Holding ${poolAddress} — recovery prob ${hold.recoveryProb.toFixed(2)} >= ${hold.holdThreshold}`,
                );
                yield* memory
                  .upsert({
                    category: "pattern",
                    content: `OOR recovery prediction held ${poolAddress}: probability ${hold.recoveryProb.toFixed(2)}`,
                    poolAddress,
                  })
                  .pipe(Effect.ignore);
                yield* audit
                  .recordDecision({
                    timestamp: Date.now(),
                    cycleId,
                    poolAddress,
                    action: "HOLD",
                    confidence: hold.recoveryProb,
                    reasoning: `[recovery-gate] probability ${hold.recoveryProb.toFixed(2)} >= ${hold.holdThreshold} — expecting mean-reversion`,
                    metrics,
                    riskResult: {
                      approved: false,
                      reason: `[recovery-gate] probability ${hold.recoveryProb.toFixed(2)} above hold threshold`,
                    },
                    executed: false,
                    paperTrading: config.paperTrading,
                  })
                  .pipe(Effect.ignore);
              }
            });

          const attemptRebalance = (
            pos: PositionRecord,
            driftPct: number,
            positionCenter: number,
          ): Effect.Effect<AgentDecision | null, Error> =>
            Effect.gen(function* () {
              const range = resolveRebalanceRange();
              const sim = simulateRebalanceBenefit(pos, range);
              if (sim === null) {
                yield* memory
                  .upsert({
                    category: "warning",
                    content: `Rebalance simulation unavailable for ${poolAddress} — rebalance skipped this cycle`,
                    poolAddress,
                  })
                  .pipe(Effect.ignore);
                return null;
              }
              // Adopted EXTERNAL positions (pubkey set, no engine deposit) are
              // manage-to-exit only: the strategy must never re-deploy the
              // user's own capital into new ranges (churn — the operator
              // reported ~1,600 gas-burning txs with zero deployed book).
              // Safety EXITs still fire; only REBALANCE is blocked.
              console.info(
                `[rebalance-sim] ${poolAddress} source=${sim.source} fees=$${sim.estimatedFeesUsd.toFixed(2)} cost=$${sim.estimatedCostUsd.toFixed(2)} net=$${sim.netBenefitUsd.toFixed(2)}`,
              );
              // F1: gas-aware gate — skip rebalance when gas cost > N days of position fees
              // Use currentValueUsd (not depositedUsd) so the share reflects the
              // position's present value, not its original deposit. If current
              // value is unknown (reconciled positions), fall back to 0 which
              // makes the gas gate reject — a conservative default.
              // F4: OOR recovery probability — if the recent bin path is
              // mean-reverting enough to plausibly recover, hold rather than
              // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
              // rebalance. Otherwise rebalance as usual.
              const recoveryProb = estimateRecoveryProbability(
                recoveryBins,
                Math.abs(pool.activeBinId - positionCenter),
              );
              const hold = decideRebalanceGasHold({
                poolTvlUsd: pool.tvlUsd,
                positionValueUsd: pos.currentValueUsd,
                poolFees24hUsd: pool.fees24hUsd,
                rebalanceGasCostNative: config.rebalanceGasCostNative,
                nativePriceUsd: config.nativePriceUsd,
                minDaysOfFeesPaidAhead: config.gasAwareMinDaysOfFeesPaidAhead,
                recoveryProb,
                recoveryHoldThreshold: config.oorRecoveryHoldThreshold,
              });
              if (hold !== null) {
                yield* recordRebalanceHold(hold);
                return null;
              }
              const take = shouldTakeRebalance({
                adoptedExternal: isAdoptedExternal(pos.positionPubKey, pos.depositedUsd),
                netBenefitUsd: sim.netBenefitUsd,
                minNetBenefitUsd: config.minRebalanceNetBenefitUsd,
                recoveryProb,
                forceThreshold: config.oorRecoveryForceRebalanceThreshold,
              });
              if (take.take) {
                return {
                  action: "REBALANCE",
                  poolAddress,
                  positionId: pos.positionId,
                  confidence: Math.min(0.7 + feeIlRatio * 0.1, 0.9),
                  reasoning: take.force
                    ? `[recovery-gate] force-rebalance — probability ${recoveryProb.toFixed(2)} <= ${config.oorRecoveryForceRebalanceThreshold}. Drift ${(driftPct * 100).toFixed(0)}%`
                    : `Drift ${(driftPct * 100).toFixed(0)}%. Net benefit: $${sim.netBenefitUsd.toFixed(2)}`,
                  rebalanceParams: {
                    newLowerBinId: range.lowerBinId,
                    newUpperBinId: range.upperBinId,
                    slippageBps: 50,
                  },
                };
              }
              return null;
            });

          // Fee-Truth rotation (rules 7+9): an incumbent seat rotates ONLY when
          // a fully admissible challenger is decisively superior after switching
          // costs — net fee velocity >= incumbent x 1.25, APR lead, fee-density
          // lead — across ROTATION_CONFIRM_OBSERVATIONS consecutive cycles.
          // Safety exits above already fired (decision set) → rotation is
          // skipped; the incumbent's own capital-protection gates win.
          const evaluateRotationChallenge = (pos: PositionRecord): AgentDecision | null => {
            if (config.challengeMode !== true || harvestBookStats.size === 0 || pool.tvlUsd <= 0) {
              return null;
            }
            const incumbentShare =
              pool.tvlUsd > 0 && pos.currentValueUsd > 0
                ? Math.min(pos.currentValueUsd / pool.tvlUsd, 1)
                : 0;
            const seat: Seat = {
              pool: poolAddress,
              apr: pool.apr,
              feeDensity: pool.tvlUsd > 0 ? pool.fees24hUsd / pool.tvlUsd : 0,
              fees24hUsd: pool.fees24hUsd,
              positionShare: incumbentShare,
              expectedInRangePct: 100,
              costsPerDayUsd: 0,
            };
            const incumbentNet = estimateNetFeeVelocityUsdPerDay(
              seat.fees24hUsd,
              seat.positionShare,
              seat.expectedInRangePct,
              seat.costsPerDayUsd,
            );
            const challengers = buildRotationChallengers(
              harvestBookStats,
              poolAddress,
              config.maxEntrySizeUsd,
              config.entrySizeTvlFraction,
            );
            // Observe the strongest challenger: net velocity (entry-cost-
            // discounted) vs the incumbent's, with the module's superiority
            // gates — increment on superior, reset on not (2-consecutive
            // observations semantics). Persisted at cycle end when dirty.
            const bestChallenger = selectBestRotationChallenger(challengers, incumbentNet);
            if (bestChallenger === null) return null;
            const rotCfg = buildRotationConfig({
              minSuperiorityPct: config.rotationMinSuperiorityPct,
              minAprLeadPct: config.rotationMinAprLeadPct,
              minFeeDensityLeadPct: config.rotationMinFeeDensityLeadPct,
              requiredConfirmations: config.rotationRequiredConfirmations,
              switchingCostUsd: config.rotationSwitchingCostUsd,
            });
            const bestNet = estimateNetFeeVelocityUsdPerDay(
              bestChallenger.fees24hUsd,
              bestChallenger.positionShare,
              bestChallenger.expectedInRangePct,
              bestChallenger.costsPerDayUsd,
            );
            const superior = isRotationSuperior({
              bestNet,
              incumbentNet,
              bestApr: bestChallenger.apr,
              seatApr: seat.apr,
              bestFeeDensity: bestChallenger.feeDensity,
              seatFeeDensity: seat.feeDensity,
              minSuperiorityPct: rotCfg.minSuperiorityPct,
              minAprLeadPct: rotCfg.minAprLeadPct,
              minFeeDensityLeadPct: rotCfg.minFeeDensityLeadPct,
              minChallengerNetFeesUsdPerDay: rotCfg.minChallengerNetFeesUsdPerDay,
            });
            const key = rotationPairKey(poolAddress, bestChallenger.pool);
            const updated = observeRotationPair(
              poolAddress,
              bestChallenger.pool,
              superior,
              rotationConfirmations,
              rotCfg.requiredConfirmations ?? 2,
            );
            if (updated.get(key) !== rotationConfirmations.get(key)) {
              rotationConfirmations.set(key, updated.get(key) ?? 0);
              rotationConfirmationsDirty = true;
            }
            const rotDecision = evaluateRotation(
              [seat],
              challengers,
              rotCfg,
              rotationConfirmations,
            );
            if (rotDecision.action === "rotate") {
              return {
                action: "EXIT",
                poolAddress,
                positionId: pos.positionId,
                confidence: 0.95,
                reasoning: `[rotation] ${rotDecision.reason}`,
              };
            }
            return null;
          };

          for (const pos of poolPositions) {
            if (decidedPositionIds.has(pos.positionId)) continue;
            let decision: AgentDecision | null = null;

            const { positionCenter, driftPct } = computeRebalanceDrift({
              activeBinId: pool.activeBinId,
              lowerBinId: pos.lowerBinId,
              upperBinId: pos.upperBinId,
            });
            const timeSinceRebal = rebalanceAgeMs(pos.lastRebalanceAt, pos.timestamp);
            const oorGraceExpired = pos.oorCycleCount >= config.oorGracePeriodCycles;

            if (
              shouldVolExitRebalance({
                highVol,
                driftPct,
                timeSinceRebal,
                minRebalanceIntervalMs: config.minRebalanceIntervalMs,
                oorGraceExpired,
              })
            ) {
              decision = {
                action: "EXIT",
                poolAddress,
                positionId: pos.positionId,
                confidence: 0.8,
                reasoning: `High volatility (σ=${volatilityStddev.toFixed(2)}) + ${(driftPct * 100).toFixed(0)}% drift — exit to wallet rather than rebalancing into new range`,
              };
              yield* recordVolExit(pos, driftPct);
            } else if (
              shouldAttemptRebalance({
                driftPct,
                timeSinceRebal,
                minRebalanceIntervalMs: config.minRebalanceIntervalMs,
                oorGraceExpired,
              })
            ) {
              decision = yield* attemptRebalance(pos, driftPct, positionCenter);
            }

            // HOLD — a held position with a healthy fee/IL and no recent warnings
            // stays put; anything else falls through to the pool's default HOLD.
            if (decision === null) {
              decision = buildHoldDecision({
                feeIlRatio,
                minFeeIlRatio: evolvedThresholds.minFeeIlRatio,
                hasRecentWarning,
                poolAddress,
                positionId: pos.positionId,
              });
            }

            if (decision === null) {
              decision = evaluateRotationChallenge(pos);
            }

            if (decision) {
              rawDecisions.push(decision);
              if (decision.action === "EXIT") poolExitFired = true;
            }
          }
        });
      yield* runRebalancePhase();

      // Idle-redeploy capture helper (opt-in): the candidate conditions +
      // weighted-score gate, evaluated for a pool whose ENTER slot was skipped
      // by the per-pool position cap. Allocation and token-risk are NOT
      // checked here — dispatch from the pass is structurally impossible for
      // a pool AT the per-pool cap (risk gate 3a and allocation gate 2 re-run
      // and re-reject verbatim), so no gate they guard can be bypassed.
      const evaluateIdleRedeployCandidate = (): IdleRedeployCandidate | null => {
        if (
          (metrics.feeIlRatioKnown ? feeIlRatio > evolvedThresholds.minFeeIlRatio * 1.5 : true) &&
          metrics.volumeAuthenticityKnown &&
          volumeAuth >= (metrics.feeIlRatioKnown ? 0.8 : evolvedThresholds.volumeAuthThreshold) &&
          metrics.binUtilizationKnown &&
          binUtilization > 0.4 &&
          pool.tvlUsd > config.minPoolTvlUsd * 2
        ) {
          const entryScore = weightedEntryScore(metrics, signalWeights);
          if (entryScore > config.weightedEntryScoreThreshold) {
            return {
              poolAddress,
              pool,
              metrics,
              entryScore,
              feeIlRatio,
              normalEntrySizeUsd: computeEntrySizeUsd({
                walletBalanceUsd,
                portfolioValueUsd,
                equityFractionUsd: config.entrySizeEquityFraction,
                tvlUsd: pool.tvlUsd,
                maxSizeUsd: config.maxEntrySizeUsd,
                tvlFractionUsd: config.entrySizeTvlFraction,
                floorUsd: config.entrySizeFloorUsd,
              }),
              volatilityStddev,
              netDriftBins,
            };
          }
        }
        return null;
      };

      /**
       * The deterministic ENTER gate stack, shared with `DECISION_ENGINE=rules`
       * (`engine/entry-gates.ts`). Built per call so every gate sees the values
       * the legacy branch sees at that point in the cycle.
       */
      const entryGateInput = (): EntryGateInput => {
        const ownBook = ownBookPositionCounts(trackedPositions, poolAddress, config.paperTrading);
        return {
          config,
          poolAddress,
          poolTvlUsd: pool.tvlUsd,
          poolFees24hUsd: pool.fees24hUsd,
          metrics,
          feeIlRatio,
          volumeAuth,
          binUtilization,
          signalWeights,
          minFeeIlRatio: evolvedThresholds.minFeeIlRatio,
          volumeAuthThreshold: evolvedThresholds.volumeAuthThreshold,
          proposedSizeUsd: entrySizeFromConfig(config, {
            walletBalanceUsd,
            portfolioValueUsd,
            poolTvlUsd: pool.tvlUsd,
          }),
          portfolioValueUsd,
          openPositions,
          ownBookOpenPositions: ownBook.open,
          ownBookPoolPositions: ownBook.pool,
        };
      };

      // ── ENTER slot: one per pool per cycle, under the per-pool cap ──────
      // A pool already exiting this cycle never re-enters in the same cycle;
      // the count cap (MAX_POSITIONS_PER_POOL) bounds stacked positions while
      // the allocation gate bounds their aggregate exposure.
      let enterGateRejected = false;
      const runEnterSlot = (): Effect.Effect<void, Error> =>
        Effect.gen(function* () {
          if (!poolExitFired && poolPositions.length < config.maxPositionsPerPool) {
            if (!preFilterPassed) {
              logger.info("Skipping ENTER — pool failed pre-filter", { pool: poolAddress });
              enterGateRejected = true;
            } else if (unresolvedPoolAddresses.has(poolAddress)) {
              logger.warn("Skipping ENTER for unresolved pool", { pool: poolAddress });
              enterGateRejected = true;
            } else if (
              !approvedPoolAddresses.includes(poolAddress) &&
              !autonomousCandidatePools.has(poolAddress) &&
              !marketScanPools.has(poolAddress) &&
              // Krystal universe keys are lowercase; v3 scan addresses are
              // checksummed — without normalization every book pool was
              // "unmanaged" and no live ENTER ever fired (operator report:
              // 116 skips while the engine holds real ETH).
              !(config.challengeMode === true && harvestBookPools.has(poolAddress.toLowerCase()))
            ) {
              logger.info("Skipping ENTER for unmanaged pool", { pool: poolAddress });
              enterGateRejected = true;
            } else {
              const runEnterWalletReadGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // Fail-closed live-entry gate: until the first SUCCESSFUL chain wallet
                  // read lands, the session seed (config.paperPortfolioUsd) is fiction
                  // and must not size/authorize a live entry (e.g. during an RPC outage
                  // at startup). EXIT is never gated here — capital protection is free.
                  if (!config.paperTrading && !walletEverReadSuccessfully) {
                    cycle.poolsDecided++;
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning:
                          "[wallet-read] No successful wallet balance read yet — live entries blocked until chain balance is known",
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: "[wallet-read] No successful wallet balance read yet",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterWalletReadGate();

              const runEnterWalletRefreshGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // Fail-closed live-entry gate: if a post-transaction wallet re-read
                  // failed after a successful LIVE ENTER earlier this cycle, the stale
                  // cycle-top balance still counts the deployed capital alongside the
                  // already-tracked new position. Serving that to later pools'
                  // allocation gates would authorize exposure above the cap, so block
                  // further entries until the next cycle re-reads the wallet.
                  if (!enterGateRejected && !config.paperTrading && liveEntriesBlockedRestOfCycle) {
                    cycle.poolsDecided++;
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning:
                          "[wallet-refresh] Wallet balance refresh failed after a live entry this cycle — further entries blocked until the next cycle keeps allocation caps honest",
                        metrics,
                        riskResult: {
                          approved: false,
                          reason:
                            "[wallet-refresh] Wallet balance refresh failed after a live entry this cycle",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterWalletRefreshGate();

              const runEnterBackoffGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  const entryBackoff = entryFailureBackoff.get(poolAddress);
                  if (
                    !enterGateRejected &&
                    entryBackoff &&
                    entryBackoff.nextAttemptAt > Date.now()
                  ) {
                    const retryAfterMs = entryBackoff.nextAttemptAt - Date.now();
                    cycle.poolsDecided++;
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning: `[entry-backoff] insufficient token balance; retry in ${Math.ceil(retryAfterMs / 60_000)} minutes`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: "Entry suppressed after insufficient token balance",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    yield* memory
                      .upsert({
                        category: "warning",
                        content: `Entry suppressed for ${poolAddress} after insufficient token balance; retry in ${Math.ceil(retryAfterMs / 60_000)} minutes.`,
                        poolAddress,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterBackoffGate();

              const runEnterCooldownGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // F7: pool cooldown check — skip ENTER if this pool is on cooldown
                  if (!enterGateRejected) {
                    const cooldown = yield* db
                      .getPoolCooldown(poolAddress)
                      .pipe(Effect.orElseSucceed(() => null));
                    if (cooldown && Date.now() < cooldown.cooldownUntil) {
                      const remainingH = (
                        (cooldown.cooldownUntil - Date.now()) /
                        3_600_000
                      ).toFixed(1);
                      console.info(
                        `[cooldown-gate] Skipping ENTER ${poolAddress} — on cooldown for ${remainingH}h (reason: ${cooldown.reason})`,
                      );
                      yield* memory
                        .upsert({
                          category: "warning",
                          content: `Pool cooldown blocked ENTER on ${poolAddress}: ${cooldown.reason} (cooldown for ${remainingH}h more)`,
                          poolAddress,
                        })
                        .pipe(Effect.ignore);
                      yield* audit
                        .recordDecision({
                          timestamp: Date.now(),
                          cycleId,
                          poolAddress,
                          action: "ENTER",
                          confidence: 0,
                          reasoning: `[cooldown-gate] ${cooldown.reason} — cooldown active for ${remainingH}h`,
                          metrics,
                          riskResult: {
                            approved: false,
                            reason: `[cooldown-gate] ${cooldown.reason}`,
                          },
                          executed: false,
                          paperTrading: config.paperTrading,
                        })
                        .pipe(Effect.ignore);
                      enterGateRejected = true;
                    }
                  }
                });
              yield* runEnterCooldownGate();

              // ── Fallen-angel ENTER (Wave 19) ───────────────────────────────
              // A pool that cleared the fallen-angel gate (RugCheck security +
              // GeckoTerminal drawdown/vol) enters on the MEAN-REVERSION thesis:
              // the fee-harvesting quality gates below ([fee-il-gate], ×1.5
              // candidate conditions, weighted score) do not apply — a deeply
              // drawn-down token has thin fee/IL by construction. Allocation,
              // token-risk and the risk tail still run verbatim. The decision
              // carries the FA lifecycle (ladder + invalidation) so execution
              // stamps the position row.
              const runFallenAngelEnter = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  const faSignal = fallenAngelSignals.get(poolAddress);
                  const openFaPositions = Array.from(trackedPositions.values()).filter(
                    (p) => p.positionMode === "fallen-angel",
                  ).length;
                  const faMaxPositions = config.fallenAngelMaxPositions ?? 2;
                  if (
                    !enterGateRejected &&
                    config.fallenAngelEnabled === true &&
                    faSignal !== undefined &&
                    openFaPositions < faMaxPositions
                  ) {
                    const faLadder = buildTpLadder(pool.currentPrice, {
                      rungs: config.fallenAngelTpRungs ?? [0.15, 0.3, 0.5],
                      fractions: config.fallenAngelTpFractions ?? [0.4, 0.3, 0.3],
                      invalidationStopPct: config.fallenAngelInvalidationStopPct ?? 0.25,
                    });
                    const faProposedSizeUsd = computeEntrySizeUsd({
                      walletBalanceUsd,
                      portfolioValueUsd,
                      equityFractionUsd: config.entrySizeEquityFraction,
                      tvlUsd: pool.tvlUsd,
                      maxSizeUsd: config.maxEntrySizeUsd,
                      tvlFractionUsd: config.entrySizeTvlFraction,
                      floorUsd: config.entrySizeFloorUsd,
                    });
                    const faAllocation = evaluatePerPoolAllocation({
                      proposedDepositUsd: faProposedSizeUsd,
                      portfolioValueUsd,
                      openPositions,
                      maxPerPoolAllocationPct: config.maxPerPoolAllocationPct,
                      maxOpenPositions: config.maxOpenPositions,
                      poolAddress,
                      maxPositionsPerPool: config.maxPositionsPerPool,
                      poolTvlUsd: pool.tvlUsd,
                      countedOpenPositions: ownBookPositionCounts(
                        trackedPositions,
                        poolAddress,
                        config.paperTrading,
                      ).open,
                      countedPoolPositions: ownBookPositionCounts(
                        trackedPositions,
                        poolAddress,
                        config.paperTrading,
                      ).pool,
                      ...(config.challengePoolShareCapPct !== undefined
                        ? { challengePoolShareCapPct: config.challengePoolShareCapPct }
                        : {}),
                    });
                    if (!faAllocation.approved) {
                      console.info(
                        `[fa-alloc-gate] Skipping FA ENTER ${poolAddress} — ${faAllocation.reason}`,
                      );
                      yield* audit
                        .recordDecision({
                          timestamp: Date.now(),
                          cycleId,
                          poolAddress,
                          action: "ENTER",
                          confidence: 0,
                          reasoning: `[fa-alloc-gate] ${faAllocation.reason}`,
                          metrics,
                          riskResult: {
                            approved: false,
                            reason: `[fa-alloc-gate] ${faAllocation.reason}`,
                          },
                          executed: false,
                          paperTrading: config.paperTrading,
                        })
                        .pipe(Effect.ignore);
                      enterGateRejected = true;
                    } else if (faLadder !== null) {
                      rawDecisions.push({
                        action: "ENTER",
                        poolAddress,
                        confidence: 0.75,
                        reasoning: `Fallen-angel: ${faSignal.assetMint} down ${(faSignal.drawdownPct * 100).toFixed(0)}% from ATH, RugCheck-clean, TVL $${pool.tvlUsd.toFixed(0)}`,
                        positionSizeUsd: faAllocation.adjustedDepositUsd,
                        positionMode: "fallen-angel",
                        tpLadderJson: serializeTpLadder(faLadder.ladder) ?? undefined,
                        invalidationStopPrice: faLadder.invalidationPrice,
                      });
                      // Consume the ENTER slot: the FA branch already pushed the
                      // decision, so the quality gates below must not run and push a
                      // duplicate ENTER for the same pool this cycle.
                      enterGateRejected = true;
                    }
                  }
                });
              yield* runFallenAngelEnter();

              const runEnterFeeIlGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // [fee-il-gate] hard ENTER floor — expected fees must beat IL. Active
                  // only when IL protection is enabled. feeIlRatio is never null
                  // (0-20, strategy-service.ts) so the numeric compare is fail-closed
                  // on 0 for REAL stats; a pool whose fees cannot cover estimated IL
                  // never enters. FULL PRINCIPLE — modeled/fabricated fee/IL is EXCLUDED
                  // from EVERY ENTER gate when feeIlRatioKnown=false (datapi-only): this
                  // hard floor, the ×1.5 candidate requirement below, and the
                  // weightedEntryScore fee term all SKIP the modeled ratio. Exclusion,
                  // not directional trust: gecko fees are a generic `0.0025 + binStep/1e4`
                  // base-rate MODEL (pool_fee_percentage is null for every CL pool) and
                  // the Data API exposes per-pool baseFeePct, so the generic model can
                  // OVERSTATE a pool's real base fee — the modeled ratio can OVERSTATE
                  // economics, so it must not vote in either direction. A gecko pool can
                  // still ENTER via the measured candidate conditions below (its volume
                  // IS real → volumeAuthenticityKnown=true). A heuristic pool still cannot
                  // enter (volume-unknown blocks the candidate gate).
                  if (!enterGateRejected && feeIlFloorViolation(entryGateInput()) !== null) {
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning: `[fee-il-gate] Fee/IL ratio ${feeIlRatio.toFixed(2)} below minimum ${config.minFeeIlRatio} — expected fees cannot beat IL`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: `[fee-il-gate] Fee/IL ${feeIlRatio.toFixed(2)} < ${config.minFeeIlRatio}`,
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterFeeIlGate();

              const runEnterFeeGasGate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // [fee-gas-gate] profitability floor: a position must expect to earn
                  // its own round-trip gas (mint+collect+burn) within a week of
                  // measured 24h fees — otherwise the entry is a guaranteed net loss
                  // for the wallet. Measured-only like the fee/IL gates: a pool with
                  // no measured fees (0) is SKIPPED, not blocked — the absence of a
                  // measured fee signal does not vote either way. Config knobs
                  // ENTER_ROUND_TRIP_GAS_USD (default $0.15) × ENTER_MIN_7D_FEE_OVER_GAS
                  // (default 1.0).
                  const gasFloor = enterGateRejected
                    ? null
                    : feeGasFloorViolation(entryGateInput());
                  if (gasFloor !== null) {
                    const { expected7dFeesUsd, gasCostUsd } = gasFloor;
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning: `[fee-gas-gate] expected 7d fees $${expected7dFeesUsd.toFixed(3)} < round-trip gas $${gasCostUsd.toFixed(3)} — entry cannot pay for itself`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: `[fee-gas-gate] 7d fees $${expected7dFeesUsd.toFixed(3)} < gas $${gasCostUsd.toFixed(3)}`,
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterFeeGasGate();
              // Modeled/fabricated fee/IL (feeIlRatioKnown=false — gecko's binStep
              // base-rate model, or heuristic) never gates the candidate in EITHER
              // direction: the Data API exposes per-pool baseFeePct, so the generic
              // model can OVERSTATE a pool's base fee and the modeled ratio can
              // OVERSTATE economics — a modeled number gets no vote here. The fee/IL
              // conjunct is therefore conditional (true when the ratio is unknown) and
              // the pool is admitted on the MEASURED conditions only — real volume
              // authenticity, on-chain bin utilization, and TVL. This matches the
              const fetchEnterProofs = () =>
                Effect.gen(function* () {
                  // [fee-il-gate] floor and the weightedEntryScore fee term above/below,
                  // which also skip the modeled ratio. A heuristic pool still cannot enter:
                  // it fails volumeAuthenticityKnown below. In challenge mode the
                  // measured-yield-vs-drawdown score must also clear the floor.
                  // Fee persistence (rule 2): a challenge ENTER requires measured fees
                  // to recur across the window — a one-off spike day must not qualify
                  // a pool. Computed only for harvest-book candidates to bound the
                  // snapshot query; a load failure fails CLOSED (rule 11: downgrade
                  // to HOLD rather than guess from stale data).
                  let persistenceDecision =
                    config.challengeMode === true && harvestBookPools.has(poolAddress.toLowerCase())
                      ? yield* db
                          .getSnapshots(
                            poolAddress,
                            Date.now() - (config.feePersistenceWindowDays ?? 7) * 86_400_000,
                            Date.now(),
                          )
                          .pipe(
                            Effect.map((snaps) =>
                              feePersistence(dailyFeeSeriesUsd(snaps), {
                                windowDays: config.feePersistenceWindowDays ?? 7,
                                minPositiveDays: config.feePersistenceMinPositiveDays ?? 4,
                                maxSpikeRatio: config.feePersistenceMaxSpikeRatio ?? 3,
                              }),
                            ),
                            Effect.catch((err) =>
                              Effect.succeed({
                                persistent: false,
                                reason: `snapshot load failed (${err instanceof Error ? err.message : String(err)})`,
                              }),
                            ),
                          )
                      : { persistent: true, reason: "not a challenge entry candidate" };
                  const applyEnterFastLane = (): Effect.Effect<void, Error> =>
                    Effect.gen(function* () {
                      // 5m chasing fast lane: small-account $30-200 bypass 4/7 persistence on spike
                      // ponytail: one check, needs gecko m5 + volAuth + TVL + vol gate already passing
                      if (
                        !persistenceDecision.persistent &&
                        config.challengeMode === true &&
                        config.challenge5mSpikeEnabled === true &&
                        pool.volume5mUsd != null &&
                        pool.volume5mUsd >= (config.challenge5mMinVolumeUsd ?? 2000) &&
                        pool.volume24hUsd > 0 &&
                        pool.volume5mUsd >=
                          (pool.volume24hUsd / 288) * (config.challenge5mMultiplier ?? 3)
                      ) {
                        persistenceDecision = {
                          persistent: true,
                          reason: `5m spike $${pool.volume5mUsd.toFixed(0)} >= ${(pool.volume24hUsd / 288).toFixed(0)}*${config.challenge5mMultiplier ?? 3} — fast lane`,
                        };
                      }
                    });
                  yield* applyEnterFastLane();
                  // Exit-route proof (rule 5): never enter a pool whose legs→ETH exit
                  // is not executable. Quoted + eth_call-simulated at realistic size
                  // by the adapter; computed only for harvest-book candidates to
                  // bound RPC cost; a verification failure fails CLOSED (no ENTER).
                  const exitRouteProof =
                    config.challengeMode === true &&
                    config.exitRouteProofRequired !== false &&
                    harvestBookPools.has(poolAddress.toLowerCase())
                      ? adapter.verifyExitRoute
                        ? yield* adapter
                            .verifyExitRoute(poolAddress, Math.min(config.maxEntrySizeUsd, 5_000))
                            .pipe(
                              Effect.catch((err) =>
                                Effect.succeed({
                                  ok: false,
                                  reason: `verify failed (${String(err).slice(0, 120)})`,
                                  proceedsUsd: null,
                                }),
                              ),
                            )
                        : {
                            ok: false,
                            reason: "verifyExitRoute not implemented",
                            proceedsUsd: null,
                          }
                      : { ok: true, reason: "not required", proceedsUsd: null };
                  return { persistenceDecision, exitRouteProof };
                });
              const { persistenceDecision, exitRouteProof } = yield* fetchEnterProofs();
              // Live funding gates (canary/live). Two pre-broadcast facts kill a
              // live ENTER on this codebase and armed the execution-failure pause
              // for a whole cycle while the agent learned them the hard way:
              //  1. A pool with zero on-chain liquidity is a dead shell — the v3
              //     mint SDK invariant throws ZERO_LIQUIDITY at execute time.
              //  2. A non-native pool (e.g. TOKEN/USDG) is unfundable from an
              //     ETH-only wallet — the adapter can only swap ETH into missing
              //     legs for native/WETH-paired pools; everything else fails
              //     "wallet can fund neither leg" with zero transactions sent.
              // Gate both BEFORE the score/alloc/token-risk work so the cycle
              // never burns a live attempt on a pool it cannot fund. These
              // rejections are audited, not failures (no safety-pause credit).
              const wethLeg =
                pool.tokenX?.toLowerCase() === WETH9.toLowerCase() ||
                pool.tokenY?.toLowerCase() === WETH9.toLowerCase();
              const nativeLegOnly = config.liveEntryNativeLegOnly === true && !config.paperTrading;
              const runEnterV4Gate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // v4 ENTERs disabled (LIVE_ENTRY_V4_ENABLED=false): this chain's
                  // fork PositionManager rejects the SDK-built v4 mint calldata, so
                  // attempts that pass the pre-broadcast sim still broadcast
                  // swap+approve txs and burn gas before the real mint dry-run
                  // reverts 'unknown reason' (verified 2026-08-16/17 — ~$0.5/day
                  // bleed). Skip v4 pools entirely: audited, not a failure.
                  const v4Disabled =
                    config.entryV4Enabled === false &&
                    !config.paperTrading &&
                    poolAddress.length === 66;
                  if (!enterGateRejected && v4Disabled) {
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning:
                          `[v4-disabled] v4 mint incompatible with chain fork — ` +
                          `LIVE_ENTRY_V4_ENABLED=false`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: "[v4-disabled] v4 mint incompatible with chain fork",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterV4Gate();
              const runEnterLiquidityFundingGates = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  if (!enterGateRejected && pool.liquidity !== undefined && pool.liquidity <= 0n) {
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning: `[liquidity] zero on-chain liquidity — dead pool`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: "[liquidity] zero on-chain liquidity",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  } else if (
                    !enterGateRejected &&
                    nativeLegOnly &&
                    !hasNativeSolLeg(pool) &&
                    !wethLeg
                  ) {
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: "ENTER",
                        confidence: 0,
                        reasoning:
                          `[funding] non-native pool excluded (LIVE_ENTRY_NATIVE_LEG_ONLY) — ` +
                          `wallet funds entries from native ETH only`,
                        metrics,
                        riskResult: {
                          approved: false,
                          reason: "[funding] non-native pool excluded (LIVE_ENTRY_NATIVE_LEG_ONLY)",
                        },
                        executed: false,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);
                    enterGateRejected = true;
                  }
                });
              yield* runEnterLiquidityFundingGates();
              const runEnterCandidate = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  // Same predicates the rule core runs (engine/entry-gates.ts), so a
                  // rules ENTER cannot accept a pool this branch would refuse.
                  const isBaseEnterEligible = (): boolean =>
                    !enterGateRejected && baseCandidateViolation(entryGateInput()) === null;
                  const isChallengeYieldEligible = (): boolean =>
                    (config.challengeMode !== true ||
                      challengePoolScore(pool).score >= (config.challengeMinScore ?? 4)) &&
                    // Yield-decay hysteresis: never (re-)enter a pool whose current
                    // yield is already below the rotation exit threshold (70% of the
                    // trailing average) — it would be rotated out next cycle, the
                    // 1-minute exit→enter churn observed on the live book.
                    (config.challengeMode !== true ||
                      !challengeYieldBelowExitThreshold(pool, challengeAvgYieldPerDayPct)) &&
                    // Fee persistence (rule 2): measured fees must recur across the
                    // window — one-off spike days must not qualify a pool.
                    (config.challengeMode !== true || persistenceDecision.persistent) &&
                    // Measured-TVL floor for challenge entries (MIN_ENTRY_TVL_USD).
                    (config.challengeMode !== true ||
                      pool.tvlUsd >= (config.minEntryTvlUsd ?? 1_000));
                  const isChallengeSafetyEligible = (): boolean =>
                    // Exit-route proof (rule 5): the exit must be proven executable
                    // before the entry is admissible.
                    (config.challengeMode !== true || exitRouteProof.ok) &&
                    // Launch-rug gate: pools younger than CHALLENGE_MIN_POOL_AGE_MS
                    // (default 6h) are excluded even at extreme yield — the BROKERS
                    // profile (32%/day yield AND -70% drawdown within hours).
                    (config.challengeMode !== true ||
                      Date.now() - (poolFirstSeenAt.get(poolAddress) ?? Date.now()) >=
                        (config.challengeMinPoolAgeMs ?? 6 * 3_600_000)) &&
                    // Portfolio hard floor (safety audit): no ENTERs below the floor
                    // % of all-time peak equity — a rug sequence must not drain the
                    // wallet through repeated re-deploys.
                    (config.challengeMode !== true ||
                      challengePeakEquityUsd <= 0 ||
                      portfolioValueUsd >=
                        challengePeakEquityUsd * ((config.challengeHardFloorPct ?? 50) / 100)) &&
                    // Per-pool loss cooldown (safety audit): a pool that realized a
                    // loss (trailing/drawdown exit) is barred from re-entry until its
                    // stale Krystal drawdown has had time to refresh — a still-crashing
                    // pool must not lure capital back.
                    (config.challengeMode !== true ||
                      !challengeLossCooldownUntil.has(poolAddress) ||
                      Date.now() >= (challengeLossCooldownUntil.get(poolAddress) ?? 0));
                  if (
                    isBaseEnterEligible() &&
                    isChallengeYieldEligible() &&
                    isChallengeSafetyEligible()
                  ) {
                    const entryScore = weightedEntryScore(metrics, signalWeights);
                    if (entryScore <= config.weightedEntryScoreThreshold) {
                      const rejectLowScoreEnter = (): Effect.Effect<void, Error> =>
                        Effect.gen(function* () {
                          yield* audit
                            .recordDecision({
                              timestamp: Date.now(),
                              cycleId,
                              poolAddress,
                              action: "ENTER",
                              confidence: 0,
                              reasoning: `[weighted-score] score ${entryScore.toFixed(3)} <= threshold ${config.weightedEntryScoreThreshold}`,
                              metrics,
                              riskResult: {
                                approved: false,
                                reason: `[weighted-score] ${entryScore.toFixed(3)} <= ${config.weightedEntryScoreThreshold}`,
                              },
                              executed: false,
                              paperTrading: config.paperTrading,
                            })
                            .pipe(Effect.ignore);
                          enterGateRejected = true;
                        });
                      yield* rejectLowScoreEnter();
                    } else {
                      const proposedSizeUsd = entrySizeFromConfig(config, {
                        walletBalanceUsd,
                        portfolioValueUsd,
                        poolTvlUsd: pool.tvlUsd,
                      });

                      // F5: per-pool allocation cap — aggregate across the pool's
                      // positions so stacked exposure can't dominate the portfolio.
                      const allocation = evaluatePerPoolAllocation({
                        proposedDepositUsd: proposedSizeUsd,
                        portfolioValueUsd,
                        openPositions,
                        maxPerPoolAllocationPct: config.maxPerPoolAllocationPct,
                        maxOpenPositions: config.maxOpenPositions,
                        poolAddress,
                        maxPositionsPerPool: config.maxPositionsPerPool,
                        poolTvlUsd: pool.tvlUsd,
                        countedOpenPositions: ownBookPositionCounts(
                          trackedPositions,
                          poolAddress,
                          config.paperTrading,
                        ).open,
                        countedPoolPositions: ownBookPositionCounts(
                          trackedPositions,
                          poolAddress,
                          config.paperTrading,
                        ).pool,
                        ...(config.challengePoolShareCapPct !== undefined
                          ? { challengePoolShareCapPct: config.challengePoolShareCapPct }
                          : {}),
                      });
                      if (!allocation.approved) {
                        const rejectAllocBlockedEnter = (): Effect.Effect<void, Error> =>
                          Effect.gen(function* () {
                            console.info(
                              `[alloc-gate] Skipping ENTER ${poolAddress} — ${allocation.reason}`,
                            );
                            yield* memory
                              .upsert({
                                category: "pattern",
                                content: `Allocation gate skipped ENTER on ${poolAddress}: ${allocation.reason}`,
                                poolAddress,
                              })
                              .pipe(Effect.ignore);
                            yield* audit
                              .recordDecision({
                                timestamp: Date.now(),
                                cycleId,
                                poolAddress,
                                action: "ENTER",
                                confidence: 0,
                                reasoning: `[alloc-gate] ${allocation.reason}`,
                                metrics,
                                riskResult: {
                                  approved: false,
                                  reason: `[alloc-gate] ${allocation.reason}`,
                                },
                                executed: false,
                                paperTrading: config.paperTrading,
                              })
                              .pipe(Effect.ignore);
                            const captureAllocBlockedCandidate = (): Effect.Effect<void, Error> =>
                              Effect.gen(function* () {
                                // Idle-redeploy capture: candidate conditions + score passed
                                // but allocation has no headroom (typically MAX_OPEN_POSITIONS
                                // reached — a slot can free mid-cycle when a LATER pool exits).
                                // The pass could dispatch this pool, so consult token-risk
                                // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                                // first EXACTLY as the in-slot gate does: a hard-risk signal
                                // disqualifies the candidate. Reuses the per-cycle token-risk
                                // cache, so this costs no round-trip when the screening seam
                                // already fetched these mints.
                                if (config.idleRedeployEnabled) {
                                  let redeployTokenRiskClean = true;
                                  if (config.jupiterTokenRiskEnabled !== false) {
                                    const redeployLegRisks = yield* Effect.promise(() =>
                                      consultTokenRisks([pool.tokenX, pool.tokenY], config),
                                    );
                                    for (const legMint of [pool.tokenX, pool.tokenY]) {
                                      const legSignal = redeployLegRisks.get(legMint);
                                      if (
                                        legSignal !== undefined &&
                                        (legSignal.isSus || legSignal.organicScoreLabel === "low")
                                      ) {
                                        redeployTokenRiskClean = false;
                                        break;
                                      }
                                    }
                                  }
                                  if (redeployTokenRiskClean) {
                                    idleRedeployCandidates.push({
                                      poolAddress,
                                      pool,
                                      metrics,
                                      entryScore,
                                      feeIlRatio,
                                      normalEntrySizeUsd: proposedSizeUsd,
                                      volatilityStddev,
                                      netDriftBins,
                                    });
                                  }
                                }
                              });
                            yield* captureAllocBlockedCandidate();
                            enterGateRejected = true;
                          });
                        yield* rejectAllocBlockedEnter();
                      } else {
                        const runEnterTokenRiskGate = (): Effect.Effect<void, Error> =>
                          Effect.gen(function* () {
                            // [token-risk] ENTER gate (Wave 18): Jupiter advisory overlay —
                            // the FINAL ENTER gate. Runs only AFTER every local predicate and
                            // the allocation cap have passed, so an allocation-dead pool (no
                            // headroom, or MAX_OPEN_POSITIONS reached) never pays the Jupiter
                            // round-trip — when Jupiter is down that was up to a 10s serial
                            // timeout per allocation-dead pool per cycle. Blocks entry when
                            // either leg carries a hard-risk signal — Jupiter isSus
                            // (aggregated RugCheck+Blockaid) or a "low" organic score.
                            // Advisory and fail-open: unknown, disabled or failed signals
                            // never block entry. Audit-reason precedence: allocation
                            // rejections log alloc-gate and consult nothing; token-risk
                            // rejections only fire for candidates that survived every local
                            // gate. Reuses the per-cycle token-risk cache, so a second
                            // consult costs no network call when the screening seam already
                            // fetched these mints.
                            if (config.jupiterTokenRiskEnabled !== false) {
                              const enterRisk = yield* Effect.promise(() =>
                                consultTokenRisks([pool.tokenX, pool.tokenY], config),
                              );
                              const legRiskReason = (
                                mint: string,
                                symbol: string,
                              ): string | null => {
                                const signal = enterRisk.get(mint);
                                if (signal === undefined) return null;
                                if (signal.isSus) {
                                  return `${symbol} (${mint}): Jupiter audit flags suspicious (isSus)`;
                                }
                                if (signal.organicScoreLabel === "low") {
                                  return `${symbol} (${mint}): Jupiter organic score is low`;
                                }
                                return null;
                              };
                              const riskReasons = [
                                legRiskReason(pool.tokenX, pool.tokenXSymbol),
                                legRiskReason(pool.tokenY, pool.tokenYSymbol),
                              ].filter((reason): reason is string => reason !== null);
                              if (riskReasons.length > 0) {
                                yield* audit
                                  .recordDecision({
                                    timestamp: Date.now(),
                                    cycleId,
                                    poolAddress,
                                    action: "ENTER",
                                    confidence: 0,
                                    reasoning: `[token-risk] ${riskReasons.join("; ")} — ENTER blocked`,
                                    metrics,
                                    riskResult: {
                                      approved: false,
                                      reason: `[token-risk] ${riskReasons.join("; ")}`,
                                    },
                                    executed: false,
                                    paperTrading: config.paperTrading,
                                  })
                                  .pipe(Effect.ignore);
                                enterGateRejected = true;
                              }
                            }
                          });
                        yield* runEnterTokenRiskGate();

                        const pushEnterDecision = (): Effect.Effect<void, Error> =>
                          Effect.gen(function* () {
                            if (!enterGateRejected) {
                              const positionSizeUsd = allocation.adjustedDepositUsd;
                              rawDecisions.push({
                                action: "ENTER",
                                poolAddress,
                                confidence: Math.min(0.5 + feeIlRatio * 0.05, 0.85),
                                reasoning: `Strong pool: Fee/IL ${feeIlRatio.toFixed(2)}, auth ${volumeAuth.toFixed(2)}, TVL $${pool.tvlUsd.toFixed(0)}`,
                                positionSizeUsd,
                              });
                              // Idle-redeploy capture: the pool passed every in-slot gate
                              // (conditions, score, allocation, token-risk), so it is a
                              // fully-vetted candidate whether or not this ENTER executes
                              // — a second position on the same pool (Wave 10) or a
                              // risk-tail rejection both leave idle capital deployable.
                              if (config.idleRedeployEnabled) {
                                idleRedeployCandidates.push({
                                  poolAddress,
                                  pool,
                                  metrics,
                                  entryScore,
                                  feeIlRatio,
                                  normalEntrySizeUsd: positionSizeUsd,
                                  volatilityStddev,
                                  netDriftBins,
                                });
                              }
                            }
                          });
                        yield* pushEnterDecision();
                      }
                    }
                  }
                });
              yield* runEnterCandidate();
            }
          }
        });
      yield* runEnterSlot();

      // Idle-redeploy capture: the per-pool position cap skipped the ENTER
      // slot entirely. A pool that still passes the candidate conditions +
      // score keeps the pass's ranking honest; dispatch is structurally
      // impossible this cycle (the cap did not move — allocation gate and risk
      // gate 3a re-run and re-reject verbatim), so no skipped gate can bite.
      const maybeCaptureIdleRedeploy = (): void => {
        if (
          config.idleRedeployEnabled &&
          !poolExitFired &&
          poolPositions.length >= config.maxPositionsPerPool &&
          !unresolvedPoolAddresses.has(poolAddress) &&
          (approvedPoolAddresses.includes(poolAddress) || marketScanPools.has(poolAddress))
        ) {
          const redeployCandidate = evaluateIdleRedeployCandidate();
          if (redeployCandidate) idleRedeployCandidates.push(redeployCandidate);
        }
      };
      maybeCaptureIdleRedeploy();

      const ensureDefaultHoldStage = (): Effect.Effect<
        ReadonlyArray<AgentDecision> | null,
        Error
      > =>
        Effect.gen(function* () {
          if (rawDecisions.length === 0 && !enterGateRejected) {
            rawDecisions.push({
              action: "HOLD",
              poolAddress,
              confidence: 0.5,
              reasoning: `No strong signal. Fee/IL: ${feeIlRatio.toFixed(2)}`,
            });
          }
          if (rawDecisions.length === 0) {
            // An ENTER gate rejected with nothing else to do — mirror the legacy
            // early-return (the rejection was already audited by the gate).
            return [];
          }
          return null;
        });
      const defaultHoldHalt = yield* ensureDefaultHoldStage();
      if (defaultHoldHalt !== null) return defaultHoldHalt;

      const runDecisionTail = (): Effect.Effect<ReadonlyArray<AgentDecision>, Error> =>
        Effect.gen(function* () {
          // ── Per-decision tail: overlay → supervised → risk → execution → audit.
          // Decisions run sequentially so a queued proposal consumed by one
          // decision is gone for the next, and so executions mutate tracking in
          // a deterministic order (per-position decisions first, ENTER last).

          // Resolve the deposit distribution for entries: a concrete configured
          // mode is used as-is; `auto` picks per pool from the recent volatility
          // regime (see recommendStrategyMode). `spot` is the default.
          const entryStrategyMode: EntryStrategyMode =
            config.entryStrategyType === "auto"
              ? recommendStrategyMode({
                  volatilityStddev,
                  highVolThreshold: config.volatilityExitStddev,
                  netDriftBins,
                })
              : config.entryStrategyType;

          const finalDecisions: AgentDecision[] = [];

          for (const rawDecision of rawDecisions) {
            let decision = rawDecision;
            // The position this decision targets (EXIT/REBALANCE/HOLD). ENTER and
            // the default positionless HOLD have none. Re-resolved against the
            // live map so executions always act on current state.
            const findTailDecisionPosition = () =>
              decision.positionId !== undefined
                ? trackedPositions.get(decision.positionId)
                : undefined;
            const pos = findTailDecisionPosition();
            const hasOpenPosition = positionsForPool(trackedPositions, poolAddress).length > 0;
            let agentProposal: AgentProposal | null = null;
            let proposalSource: "queue" | "sync" | undefined;
            let appliedQueuedProposalId: string | undefined;
            /** True when a full/supervised proposal replaced the deterministic decision. */
            let appliedAgentProposal = false;
            /** True when any proposal (echo or behavior-changing) was validated and applied. */
            let proposalValidated = false;
            /** The deterministic decision before an applied proposal replaced it. */
            let preApplyDecision: AgentDecision | undefined;

            const resolveTailAgentOverlay = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (config.agentiveMode) {
                  const proposalMode = config.agentProposalMode;
                  const now = Date.now();

                  if (proposalMode === "veto") {
                    const resolveTailVeto = (): Effect.Effect<void, Error> =>
                      Effect.gen(function* () {
                        // Veto is a safety overlay: it runs independently of the proposal
                        // backoff/circuit-breaker path so a transient failure cannot silence it.
                        let vetoFetchFailed = false;
                        let vetoWarnEligible = false;
                        const vetoStartedAt = Date.now();
                        const enhanced = yield* agent
                          .enhanceDecision(decision, {
                            decision,
                            pool,
                            metrics,
                            warnings,
                            recentDecisions: yield* audit
                              .getRecentDecisions(10)
                              .pipe(Effect.orElseSucceed(() => [])),
                            hasOpenPosition,
                            ...(pos !== undefined
                              ? { position: toAgentPositionState(pos, Date.now()) }
                              : {}),
                          })
                          .pipe(
                            // Bound the ENTIRE veto op by the veto deadline, CONNECT included.
                            // sendPrompt's per-request timer only starts AFTER the transport
                            // (re)connects (Gateway ~10s handshake; ACP ensureSession on the
                            // general AGENT_PROMPT_TIMEOUT_MS), so an outer deadline is the only
                            // thing keeping a stalled reconnect from delaying a capital-protecting
                            // EXIT past AGENT_VETO_TIMEOUT_MS. Fails open via the catch below.
                            Effect.timeoutOrElse({
                              duration: `${config.agentVetoTimeoutMs} millis`,
                              orElse: () =>
                                Effect.fail(
                                  new Error(
                                    `Agent veto review timed out after ${config.agentVetoTimeoutMs}ms (transport connect/session establishment + prompt exceeded the veto budget)`,
                                  ),
                                ),
                            }),
                            Effect.catch((err) => {
                              vetoFetchFailed = true;
                              const elapsedMs = Date.now() - vetoStartedAt;
                              const message = underlyingErrorMessage(err);
                              // Compute throttle eligibility ONCE: the catch owns the single
                              // throttle read+set so the warn log and the memory warning below
                              // fire together exactly once per veto-warning window
                              // (agentProposalStaleMs, per pool). The memory block reuses
                              // vetoWarnEligible instead of re-reading the map — a second read
                              // would see the just-set timestamp and skip the memory write.
                              // Suppressed occurrences stay at debug with no memory entry.
                              // Fail-open preserved: always resolves to null, decision unchanged.
                              vetoWarnEligible =
                                now - (vetoWarningThrottle.get(poolAddress) ?? 0) >
                                config.agentProposalStaleMs;
                              if (vetoWarnEligible) {
                                vetoWarningThrottle.set(poolAddress, now);
                                logger.warn("Agent veto fetch failed", {
                                  pool: poolAddress,
                                  error: message,
                                  elapsedMs,
                                  timeoutMs: config.agentVetoTimeoutMs,
                                  gatewayUrl: config.agentGatewayUrl,
                                });
                              } else {
                                logger.debug("Agent veto fetch failed (throttled)", {
                                  pool: poolAddress,
                                  error: message,
                                  elapsedMs,
                                });
                              }
                              return Effect.succeed(null);
                            }),
                          );
                        if (enhanced) {
                          logger.info("Agent override", {
                            pool: poolAddress,
                            from: decision.action,
                            to: enhanced.action,
                            fromConfidence: decision.confidence.toFixed(2),
                            toConfidence: enhanced.confidence.toFixed(2),
                          });
                          decision = enhanced;
                        } else if (vetoFetchFailed && vetoWarnEligible) {
                          // Throttle already consumed in the catch above: this fires
                          // together with the warn log, exactly once per window.
                          yield* memory
                            .upsert({
                              category: "warning",
                              content: `Agent veto fetch failed for ${poolAddress}`,
                              poolAddress,
                            })
                            .pipe(Effect.ignore);
                        }
                      });
                    yield* resolveTailVeto();
                  } else {
                    // suggest | supervised | full
                    // HTTP queue consumption is independent of sync advisor backoff /
                    // circuit-breaker state so AgentNoOp and failed local runtimes cannot
                    // suppress already-enqueued /propose proposals.
                    const poolCircuitBreaker = getPoolCircuitBreaker(poolAddress);
                    let syncFetchFailed = false;

                    const snapshot = yield* agentState.getSnapshot();
                    const queuedProposal = findPendingProposal(
                      snapshot.pendingProposals,
                      poolAddress,
                      proposalMode,
                      config.agentProposalStaleMs,
                      now,
                    );
                    if (queuedProposal) {
                      agentProposal = queuedProposal;
                      proposalSource = "queue";
                    }

                    const fetchTailSyncProposal = (): Effect.Effect<void, Error> =>
                      Effect.gen(function* () {
                        if (!agentProposal && proposalMode !== "supervised") {
                          const agentStatus = yield* agent.getStatus().pipe(
                            Effect.orElseSucceed(() => ({
                              connected: false,
                              transport: null,
                              lastPromptAt: null,
                              errorCount: 0,
                            })),
                          );
                          if (!hasSyncProposalTransport(agentStatus)) {
                            // No local runtime / AgentNoOp: skip sync without recording failure.
                          } else if (!poolCircuitBreaker.canTry(now)) {
                            logger.info("Agent proposal circuit breaker open — skipping sync", {
                              pool: poolAddress,
                            });
                          } else if (
                            isProposalBackoffActive(proposalBackoff.get(poolAddress), now)
                          ) {
                            logger.info("Agent proposal sync skipped — backoff active", {
                              pool: poolAddress,
                            });
                          } else {
                            const runTailSyncRequest = (): Effect.Effect<void, Error> =>
                              Effect.gen(function* () {
                                // Latency skip mirrors the veto path: when the rolling p95 of
                                // proposal latencies exceeds the proposal budget, skip the
                                // round trip fail-open WITHOUT arming backoff/circuit failure
                                // (a slow model is not a bad advisor).
                                const latencySkipped = yield* agent.shouldSkipSyncProposal();
                                if (latencySkipped) {
                                  logger.info(
                                    "Agent proposal sync skipped — rolling p95 latency exceeds proposal budget",
                                    { pool: poolAddress },
                                  );
                                } else {
                                  const requestTailSyncProposal = (): Effect.Effect<void, Error> =>
                                    Effect.gen(function* () {
                                      const syncProposal = yield* agent
                                        .enhanceDecision(decision, {
                                          decision,
                                          pool,
                                          metrics,
                                          warnings,
                                          recentDecisions: yield* audit
                                            .getRecentDecisions(10)
                                            .pipe(Effect.orElseSucceed(() => [])),
                                          hasOpenPosition,
                                          ...(pos !== undefined
                                            ? { position: toAgentPositionState(pos, Date.now()) }
                                            : {}),
                                        })
                                        .pipe(
                                          // Outer deadline mirrors the veto path: sendPrompt's own
                                          // timer starts only AFTER transport (re)connect, so a
                                          // stalled reconnect must not hold the decision loop past
                                          // the proposal budget.
                                          Effect.timeoutOrElse({
                                            duration: `${config.agentProposalTimeoutMs} millis`,
                                            orElse: () =>
                                              Effect.fail(
                                                new Error(
                                                  `Agent proposal sync timed out after ${config.agentProposalTimeoutMs}ms`,
                                                ),
                                              ),
                                          }),
                                          Effect.catch((err) => {
                                            syncFetchFailed = true;
                                            logger.warn("Agent proposal fetch failed", {
                                              pool: poolAddress,
                                              error: String(err),
                                            });
                                            return Effect.succeed(null);
                                          }),
                                        );
                                      if (syncProposal && isAgentProposal(syncProposal)) {
                                        agentProposal = syncProposal;
                                        proposalSource = "sync";
                                      } else if (syncProposal === null) {
                                        // Real transport attempt returned null (parse/timeout/etc.).
                                        syncFetchFailed = true;
                                      }
                                    });
                                  yield* requestTailSyncProposal();
                                }
                              });
                            yield* runTailSyncRequest();
                          }
                        }
                      });
                    yield* fetchTailSyncProposal();

                    const applyTailAgentProposal = (): Effect.Effect<void, Error> =>
                      Effect.gen(function* () {
                        if (agentProposal) {
                          const poolBackoff = proposalBackoff.get(poolAddress);
                          const proposalToEvaluate = {
                            ...agentProposal,
                            ...(agentProposal.originalAction === undefined
                              ? { originalAction: decision.action }
                              : {}),
                            ...(agentProposal.originalConfidence === undefined
                              ? { originalConfidence: decision.confidence }
                              : {}),
                          };
                          let validation = evaluateAgentProposal(
                            proposalToEvaluate,
                            {
                              openPositions,
                              portfolioValueUsd,
                              recentPnlUsd,
                              poolAddress,
                              originalDecision: decision,
                              activeBinId: pool.activeBinId,
                            },
                            config,
                          );

                          const applyTailRebalanceCapitalGate = (): Effect.Effect<void, Error> =>
                            Effect.gen(function* () {
                              // Re-run deterministic capital-protection gates for agent REBALANCE
                              // so advisors cannot skip min-interval / gas / recovery policy.
                              // The gated position is the adjusted decision's target (inherited
                              // from the deterministic decision by proposal validation).
                              const gatePosId =
                                validation.adjustedDecision?.positionId ?? decision.positionId;
                              const gatePos =
                                gatePosId !== undefined
                                  ? trackedPositions.get(gatePosId)
                                  : undefined;
                              const gatePosAdopted =
                                gatePos !== undefined &&
                                gatePos.positionPubKey != null &&
                                gatePos.depositedUsd <= 0;
                              if (
                                validation.valid &&
                                validation.adjustedDecision?.action === "REBALANCE" &&
                                gatePos !== undefined &&
                                // Adopted external positions are manage-to-exit only — never
                                // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                                // rebalance the user's own capital (same guard as the
                                // deterministic path).
                                !gatePosAdopted
                              ) {
                                const currentLowerBinId = gatePos.lowerBinId;
                                const currentUpperBinId = gatePos.upperBinId;
                                const positionCenter = (currentLowerBinId + currentUpperBinId) / 2;
                                const oorGraceExpired =
                                  gatePos.oorCycleCount >= config.oorGracePeriodCycles;
                                const recoveryProb = estimateRecoveryProbability(
                                  recoveryBins,
                                  Math.abs(pool.activeBinId - positionCenter),
                                );
                                const positionSharePct =
                                  pool.tvlUsd > 0 && gatePos.currentValueUsd > 0
                                    ? Math.min(gatePos.currentValueUsd / pool.tvlUsd, 1)
                                    : 0;
                                const positionDailyFeesUsd = pool.fees24hUsd * positionSharePct;
                                const capitalGate = evaluateAgentRebalanceCapitalGates({
                                  now,
                                  lastRebalanceAt: gatePos.lastRebalanceAt ?? 0,
                                  positionTimestamp: gatePos.timestamp,
                                  minRebalanceIntervalMs: config.minRebalanceIntervalMs,
                                  oorGraceExpired,
                                  rebalanceGasCostNative: config.rebalanceGasCostNative,
                                  nativePriceUsd: config.nativePriceUsd,
                                  positionDailyFeesUsd,
                                  minDaysOfFeesPaidAhead: config.gasAwareMinDaysOfFeesPaidAhead,
                                  recoveryProbability: recoveryProb,
                                  oorRecoveryHoldThreshold: config.oorRecoveryHoldThreshold,
                                });
                                if (!capitalGate.approved) {
                                  validation = { valid: false, reason: capitalGate.reason };
                                }
                              }
                            });
                          yield* applyTailRebalanceCapitalGate();

                          if (validation.valid && validation.adjustedDecision) {
                            if (proposalMode === "suggest") {
                              const recordTailSuggestion = (
                                adjusted: AgentDecision,
                                queueProposalId: string | undefined,
                              ): Effect.Effect<void, Error> =>
                                Effect.gen(function* () {
                                  logger.info("Agent proposal suggested (advisory)", {
                                    source: proposalSource,
                                    pool: poolAddress,
                                    from: decision.action,
                                    suggested: adjusted.action,
                                  });
                                  yield* memory
                                    .upsert({
                                      category: "pattern",
                                      content: `Advisory suggestion for ${poolAddress}: ${adjusted.action} (confidence ${adjusted.confidence.toFixed(2)})`,
                                      poolAddress,
                                    })
                                    .pipe(Effect.ignore);

                                  proposalBackoff.delete(poolAddress);
                                  poolCircuitBreaker.recordSuccess();

                                  if (proposalSource === "queue" && queueProposalId) {
                                    yield* agentState
                                      .dequeueProposals([queueProposalId])
                                      .pipe(Effect.ignore);
                                  }
                                });
                              yield* recordTailSuggestion(
                                validation.adjustedDecision,
                                agentProposal.proposalId,
                              );
                            } else {
                              const applyTailValidatedProposal = (
                                adjusted: AgentDecision,
                                queueProposalId: string | undefined,
                              ): Effect.Effect<void, Error> =>
                                Effect.gen(function* () {
                                  logger.info("Agent proposal applied", {
                                    source: proposalSource,
                                    pool: poolAddress,
                                    from: decision.action,
                                    to: adjusted.action,
                                  });
                                  preApplyDecision = decision;
                                  const originalAction = decision.action;
                                  const deterministicReasoning = decision.reasoning;
                                  decision = adjusted;
                                  if (
                                    originalAction === "EXIT" &&
                                    decision.action === "EXIT" &&
                                    deterministicReasoning.length > 0
                                  ) {
                                    decision = { ...decision, reasoning: deterministicReasoning };
                                  }
                                  // Only count real executable changes toward risk-deny backoff /
                                  // circuit failure. Pure preserve-original echoes that later
                                  // fail the confidence gate must not silence the advisor.
                                  // Defer backoff clear / circuit success until risk.evaluate
                                  // approves — otherwise apply→risk-deny loops reset counters.
                                  proposalValidated = true;
                                  if (
                                    decisionChangesExecutableBehavior(
                                      preApplyDecision,
                                      decision,
                                      config.confidenceThreshold,
                                    )
                                  ) {
                                    appliedAgentProposal = true;
                                  }

                                  // Queued proposals are retained until execution succeeds (or
                                  // the applied decision is a non-executing HOLD) so a
                                  // transient failure can be retried on the next cycle.
                                  // Deterministic risk denials reject/drop the proposal earlier.
                                  // No-op echoes still set the id so the queue entry is consumed.
                                  if (proposalSource === "queue" && queueProposalId) {
                                    appliedQueuedProposalId = queueProposalId;
                                  }
                                });
                              yield* applyTailValidatedProposal(
                                validation.adjustedDecision,
                                agentProposal.proposalId,
                              );
                            }
                            yield* agentState
                              .setAgentPolicy({ lastProposalAt: now })
                              .pipe(Effect.ignore);
                          } else {
                            const rejectTailAgentProposal = (
                              queueProposalId: string | undefined,
                            ): Effect.Effect<void, Error> =>
                              Effect.gen(function* () {
                                logger.warn("Agent proposal rejected", {
                                  source: proposalSource,
                                  pool: poolAddress,
                                  reason: validation.reason,
                                });
                                proposalBackoff.set(
                                  poolAddress,
                                  nextProposalBackoff(poolBackoff, now, {
                                    baseMs: config.agentProposalBackoffBaseMs,
                                    maxMs: config.agentProposalBackoffMaxMs,
                                  }),
                                );
                                poolCircuitBreaker.recordFailure(now);
                                yield* memory
                                  .upsert({
                                    category: "warning",
                                    content: `Agent proposal rejected for ${poolAddress}: ${validation.reason}`,
                                    poolAddress,
                                  })
                                  .pipe(Effect.ignore);

                                if (proposalSource === "queue" && queueProposalId) {
                                  yield* agentState
                                    .rejectProposal(queueProposalId)
                                    .pipe(Effect.ignore);
                                }
                                yield* agentState
                                  .setAgentPolicy({ lastProposalAt: now })
                                  .pipe(Effect.ignore);
                              });
                            yield* rejectTailAgentProposal(agentProposal.proposalId);
                          }
                        } else if (syncFetchFailed) {
                          logger.warn("Agent proposal fetch failed — recording backoff", {
                            pool: poolAddress,
                          });
                          proposalBackoff.set(
                            poolAddress,
                            nextProposalBackoff(proposalBackoff.get(poolAddress), now, {
                              baseMs: config.agentProposalBackoffBaseMs,
                              maxMs: config.agentProposalBackoffMaxMs,
                            }),
                          );
                          poolCircuitBreaker.recordFailure(now);
                          yield* memory
                            .upsert({
                              category: "warning",
                              content: `Agent proposal fetch failed for ${poolAddress}`,
                              poolAddress,
                            })
                            .pipe(Effect.ignore);
                        }
                      });
                    yield* applyTailAgentProposal();
                  }
                }
              });
            yield* resolveTailAgentOverlay();

            const applyTailSupervisedAndCopyBoost = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                // Supervised mode gates execution on human approval: without an applied
                // approved proposal, ENTER/REBALANCE decisions are held until one is
                // available. Deterministic EXITs are exempt — they are safety actions
                // the engine keeps final authority over.
                if (
                  shouldHoldForSupervisedApproval(
                    config.agentiveMode,
                    config.agentProposalMode,
                    appliedQueuedProposalId !== undefined,
                    decision.action,
                  )
                ) {
                  logger.info("Supervised mode: holding decision pending approved proposal", {
                    pool: poolAddress,
                    action: decision.action,
                  });
                  decision = {
                    ...decision,
                    action: "HOLD",
                    reasoning: `Supervised mode: awaiting approved proposal (held ${decision.action}: ${decision.reasoning})`,
                  };
                }

                const copySignalResult =
                  copySignalsOption._tag === "Some"
                    ? yield* copySignalsOption.value.getBoost(poolAddress, Date.now())
                    : { boost: 0, wallets: [], ignored: 0 };
                if (copySignalResult.boost > 0 && decision.action !== "EXIT") {
                  decision = applyCopySignalBoost(
                    decision,
                    copySignalResult,
                    config.copySignalsMaxBoost ?? 0.05,
                  );
                  logger.info("Applied bounded copy-trading signal boost", {
                    pool: poolAddress,
                    boost: copySignalResult.boost,
                    wallets: copySignalResult.wallets.length,
                    ignored: copySignalResult.ignored,
                    paperTrading: config.paperTrading,
                  });
                }
              });
            yield* applyTailSupervisedAndCopyBoost();

            const applyTailHardStops = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                // Risk evaluation. HOLD executes nothing, so risk gates are skipped for
                // it — every rejection used to write a 60-day warning memory, and those
                // warnings then suppressed the good-HOLD branch (hasRecentWarning),
                // feeding a self-sustaining spam loop that flooded vector memory.
                // Hard tail cut: HOLD positions down >20% and OOR >24h never got cut
                // because HOLD skips risk gates (see above). Force EXIT here.
                // ponytail: 20%/24h covers the observed -99% tails (0x4722) with one check
                if (decision.action === "HOLD" && decision.poolAddress) {
                  const tailPos = [...trackedPositions.values()].find(
                    (p) =>
                      p.poolAddress === decision.poolAddress &&
                      p.paperExitedAt == null &&
                      p.closedAt == null,
                  );
                  if (
                    tailPos?.depositedUsd &&
                    tailPos.depositedUsd > 0 &&
                    tailPos.outOfRangeSince != null &&
                    (tailPos.currentValueUsd - tailPos.depositedUsd) / tailPos.depositedUsd <
                      -0.2 &&
                    Date.now() - tailPos.outOfRangeSince > 24 * 3600 * 1000
                  ) {
                    const lossPct =
                      ((tailPos.currentValueUsd - tailPos.depositedUsd) / tailPos.depositedUsd) *
                      100;
                    const oorH = (Date.now() - tailPos.outOfRangeSince) / 3600000;
                    decision = {
                      ...decision,
                      action: "EXIT",
                      confidence: 1,
                      reasoning: `[hard-stop] ${lossPct.toFixed(1)}% + ${oorH.toFixed(1)}h OOR — tail cut`,
                      positionId: tailPos.positionId,
                    };
                  }
                }
                const applyTailTimeStop = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    // Smart exit: time-based — stale position beyond max age (e.g., 72h) with low fee yield
                    // ponytail: one check, disabled when 0 (default) so tests unchanged
                    if (
                      decision.action === "HOLD" &&
                      (config.maxPositionAgeMs ?? 0) > 0 &&
                      decision.poolAddress
                    ) {
                      const agedPos = [...trackedPositions.values()].find(
                        (p) =>
                          p.poolAddress === decision.poolAddress &&
                          p.paperExitedAt == null &&
                          p.closedAt == null,
                      );
                      if (
                        agedPos &&
                        Date.now() - agedPos.timestamp > (config.maxPositionAgeMs ?? 0)
                      ) {
                        const ageH = (Date.now() - agedPos.timestamp) / 3600000;
                        decision = {
                          ...decision,
                          action: "EXIT",
                          confidence: 0.9,
                          reasoning: `[time-stop] ${ageH.toFixed(1)}h > ${(config.maxPositionAgeMs ?? 0) / 3600000}h — stale`,
                          positionId: agedPos.positionId,
                        };
                      }
                    }
                  });
                yield* applyTailTimeStop();
              });
            yield* applyTailHardStops();
            // Measured 24h price range from our own snapshots (gate 4a). Skipped
            // when the window has <4 samples — a fresh pool has no history yet.
            const observedRange = yield* db
              .getObservedPriceRange(poolAddress, Date.now() - 86_400_000, Date.now())
              .pipe(Effect.orElseSucceed(() => null));
            const riskCtx = {
              openPositions,
              portfolioValueUsd,
              recentPnlUsd,
              poolAddress,
              activeBinId: pool.activeBinId,
              positionId: decision.positionId,
              minEntrySizeUsd: config.entrySizeFloorUsd,
              ...(observedRange !== null &&
                observedRange.samples >= 4 && {
                  observedPriceRangePct: observedRange.rangePct,
                }),
            };
            const evaluateTailRisk = (): Effect.Effect<RiskResult, Error> =>
              Effect.gen(function* () {
                // Issue #148: the wallet safety pause is informational in shadow mode
                // (no-send by design) — it must never block a decision there.
                const pauseBlockReason = safetyPauseBlockReason(
                  autonomousExecution?.mode,
                  activeSafetyPause,
                  decision.action,
                );
                const riskResult: RiskResult =
                  pauseBlockReason === null
                    ? decision.action === "HOLD"
                      ? { approved: true, reason: "HOLD — no execution; risk gates skipped" }
                      : risk.evaluate(decision, riskCtx)
                    : { approved: false, reason: pauseBlockReason };

                // Apply risk-adjusted position size cap
                if (riskResult.adjustedSizeUsd && decision.action === "ENTER") {
                  decision.positionSizeUsd = riskResult.adjustedSizeUsd;
                  decision.reasoning += ` (size capped to $${riskResult.adjustedSizeUsd.toFixed(0)})`;
                }
                return riskResult;
              });
            const buildDecisionTelemetryInput = (
              legacy: AgentDecision,
              riskApproved: boolean,
            ): ShadowInput => {
              const positionId = legacy.positionId ?? pos?.positionId;
              const poolExposureUsd = openPositions
                .filter((p) => p.poolAddress === poolAddress)
                .reduce((sum, p) => sum + p.currentValueUsd, 0);
              return {
                now: Date.now(),
                cycleId,
                config,
                pool,
                metrics,
                // An ENTER targets a NEW position: evaluating it against the
                // pool's existing position would make every entry rule
                // position-scoped and silently emit HOLD for a second slot.
                position: legacy.action === "ENTER" ? null : (pos ?? null),
                portfolio: {
                  valueUsd: portfolioValueUsd,
                  openPositions: openPositions.length,
                  poolPositions: positionsForPool(trackedPositions, poolAddress).length,
                  poolExposureUsd,
                  dailyDrawdownPct,
                  stopLossBreachCycles:
                    positionId === undefined ? 0 : (stopLossBreachCount.get(positionId) ?? 0),
                  trailingStopBreachCycles:
                    positionId === undefined ? 0 : (trailingStopBreachCount.get(positionId) ?? 0),
                },
                volatilityStddev,
                netDriftBins,
                observedRangePct:
                  observedRange !== null && observedRange.samples >= 4
                    ? observedRange.rangePct
                    : null,
                candidateSizeUsd:
                  legacy.action === "ENTER"
                    ? (legacy.positionSizeUsd ?? 0)
                    : (pos?.currentValueUsd ?? 0),
                legacyDecision: legacy,
                riskApproved,
                legacyJournalId: randomUUID(),
                shadowJournalId: randomUUID(),
              };
            };

            // Snapshot before any adoption: the journal must record what the
            // branch table decided, not the verb the rule core replaced it with,
            // and the risk gates cap the size of the ORIGINAL decision.
            const legacyDecision = decision;

            /**
             * A rules-initiated ENTER must clear the same gate stack as the
             * legacy branch before it can carry a size. Challenge mode is
             * refused outright: fee persistence, the exit-route proof and the
             * pool-age gates are I/O this planner does not model, and skipping
             * them is exactly how the BROKERS profile got funded.
             *
             * Split into three small checks so each stays readable: which slot
             * the pool may use, whether the wallet/token side is safe, and the
             * stateful gates (cooldown).
             */
            const ruleEntryEligibilityRefusal = (): string | null => {
              if (config.challengeMode === true) {
                return "challenge mode — proofs and pool-age gates are not modelled here";
              }
              // Capital recycling: the legacy slot never re-enters a pool that
              // exited this cycle, and the rule core must not either.
              if (poolExitFired) return "pool already exited this cycle";
              if (!preFilterPassed) return "pool failed pre-filter";
              if (unresolvedPoolAddresses.has(poolAddress)) return "pool address unresolved";
              if (
                !approvedPoolAddresses.includes(poolAddress) &&
                !autonomousCandidatePools.has(poolAddress) &&
                !marketScanPools.has(poolAddress)
              ) {
                return "pool is not managed";
              }
              if (
                openPositions.filter((p) => p.poolAddress === poolAddress).length >=
                config.maxPositionsPerPool
              ) {
                return "per-pool position cap reached";
              }
              return null;
            };

            /**
             * The advisor/human boundary owns some decisions. A supervised hold
             * or an applied proposal must never be overridden by the rule core,
             * or the approval gate is decorative.
             */
            const ruleEntryOwnershipRefusal = (): string | null => {
              if (appliedAgentProposal) return "advisor proposal owns this decision";
              if (
                config.agentiveMode === true &&
                config.agentProposalMode === "supervised" &&
                appliedQueuedProposalId === undefined
              ) {
                return "supervised mode — awaiting an approved proposal";
              }
              return null;
            };

            const ruleEntryChainRefusal = (): string | null => {
              if (
                config.entryV4Enabled === false &&
                !config.paperTrading &&
                poolAddress.length === 66
              ) {
                return "v4 entries disabled on this chain fork";
              }
              if (pool.liquidity !== undefined && pool.liquidity <= 0n) {
                return "zero on-chain liquidity";
              }
              if (config.liveEntryNativeLegOnly === true && !config.paperTrading) {
                const wethLeg =
                  pool.tokenX?.toLowerCase() === WETH9.toLowerCase() ||
                  pool.tokenY?.toLowerCase() === WETH9.toLowerCase();
                if (!hasNativeSolLeg(pool) && !wethLeg) {
                  return "non-native pool excluded by LIVE_ENTRY_NATIVE_LEG_ONLY";
                }
              }
              return null;
            };

            const ruleEntryWalletRefusal = (): string | null => {
              if (!config.paperTrading && !walletEverReadSuccessfully) {
                return "no successful wallet read yet";
              }
              if (!config.paperTrading && liveEntriesBlockedRestOfCycle) {
                return "wallet refresh failed earlier this cycle";
              }
              const backoff = entryFailureBackoff.get(poolAddress);
              if (backoff !== undefined && backoff.nextAttemptAt > Date.now()) {
                return "entry backoff active";
              }
              return null;
            };

            const planRuleEntry = (): Effect.Effect<
              { readonly positionSizeUsd: number } | null,
              Error
            > =>
              Effect.gen(function* () {
                const refuse = (reason: string): null => {
                  logger.info("Rules ENTER refused", { pool: poolAddress, reason });
                  return null;
                };
                const ineligible = ruleEntryEligibilityRefusal();
                if (ineligible !== null) return refuse(ineligible);
                const ownershipRefusal = ruleEntryOwnershipRefusal();
                if (ownershipRefusal !== null) return refuse(ownershipRefusal);
                const chainRefusal = ruleEntryChainRefusal();
                if (chainRefusal !== null) return refuse(chainRefusal);
                const walletRefusal = ruleEntryWalletRefusal();
                if (walletRefusal !== null) return refuse(walletRefusal);

                const cooldown = yield* db
                  .getPoolCooldown(poolAddress)
                  .pipe(Effect.orElseSucceed(() => null));
                if (cooldown !== null && Date.now() < cooldown.cooldownUntil) {
                  return refuse(`pool cooldown active — ${cooldown.reason}`);
                }

                const gates = evaluateEntryGates(entryGateInput());
                if (!gates.approved) return refuse(gates.reason);

                if (config.jupiterTokenRiskEnabled !== false) {
                  const risks = yield* Effect.promise(() =>
                    consultTokenRisks([pool.tokenX, pool.tokenY], config),
                  );
                  for (const mint of [pool.tokenX, pool.tokenY]) {
                    const signal = risks.get(mint);
                    if (
                      signal !== undefined &&
                      (signal.isSus || signal.organicScoreLabel === "low")
                    ) {
                      return refuse(`token risk on ${mint}`);
                    }
                  }
                }
                return { positionSizeUsd: gates.positionSizeUsd };
              });

            /**
             * `DECISION_ENGINE=rules` runs the rule core BEFORE the risk gates
             * and adopts its action, so every gate below evaluates what will
             * actually be dispatched. Shadow mode does no work here — the same
             * evaluation is journalled after the risk gates, as it always was.
             */
            let ruleAdoption: AdoptionResult | null = null;
            const applyRuleEngine = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (config.decisionEngine !== "rules") return;
                // A positionless HOLD is still worth evaluating here: an ENTER
                // the core would propose IS that case. Journaling stays gated
                // below (a plain HOLD writes no row), not the evaluation.
                const engineDecision = yield* decisionSvc.decide(
                  buildDecideInput(buildDecisionTelemetryInput(legacyDecision, true)),
                );
                const openPoolPositions = openPositions.filter(
                  (p) => p.poolAddress === poolAddress,
                );
                // Underivable target (several positions, none named) means the
                // EXIT is refused rather than closing an arbitrary row.
                const targetPositionId =
                  pos?.positionId ??
                  (openPoolPositions.length === 1 ? (openPoolPositions[0]?.id ?? null) : null);
                const entryPlan =
                  engineDecision.action === "ENTER" && legacyDecision.action !== "ENTER"
                    ? yield* planRuleEntry()
                    : null;
                const adoption = adoptRuleDecision({
                  legacy: legacyDecision,
                  engine: engineDecision,
                  targetPositionId,
                  entry: entryPlan,
                });
                ruleAdoption = adoption;
                if (!adoption.adopted) {
                  if (adoption.verdict !== "agreed") {
                    logger.info("Rules action not dispatched", {
                      pool: poolAddress,
                      detail: adoption.detail,
                    });
                  }
                  return;
                }
                logger.info("Decision adopted from rules", {
                  pool: poolAddress,
                  from: legacyDecision.action,
                  to: adoption.decision.action,
                  detail: adoption.detail,
                });
                decision = adoption.decision;
              });
            yield* applyRuleEngine();

            let riskResult: RiskResult = yield* evaluateTailRisk();

            /**
             * Journal the decision (with its facts and economics) and, when
             * armed, enforce the unit-economics verdict. Runs after the risk
             * gates so the row records what was actually approved, and before
             * execution so a negative-EV action can be suppressed.
             */
            const persistDecisionJournal = (
              shadow: ShadowOutput,
              enforced: boolean,
            ): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                // The row is written AFTER the gate so its kind reflects what
                // actually happened: an overridden or gate-suppressed action is
                // `suppressed`, not a proposal that silently never ran.
                yield* db
                  .saveDecisionJournal({
                    ...shadow.legacyRow,
                    kind: enforced || !riskResult.approved ? "suppressed" : "proposed",
                  })
                  .pipe(Effect.ignore);
                if (shadow.shadowRow === null) return;
                yield* db
                  .saveDecisionJournal({
                    ...shadow.shadowRow,
                    kind: !enforced ? "shadow" : riskResult.approved ? "proposed" : "suppressed",
                  })
                  .pipe(Effect.ignore);
                const comparison = compareDecisions(
                  { action: shadow.legacyRow.action, confidence: shadow.legacyRow.confidence },
                  shadow.engineDecision,
                );
                logger.info("Decision shadow", {
                  pool: poolAddress,
                  agree: comparison.agree,
                  enforced,
                  detail: comparison.summary,
                });
              });

            const recordDecisionTelemetry = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (config.decisionEngine === "legacy" && config.unitEconomicsGate === "off") {
                  return;
                }
                // HOLD on a pool with no position is not a decision worth a row —
                // unless the rule core adopted it into an action that DID run.
                if (
                  legacyDecision.action === "HOLD" &&
                  pos === undefined &&
                  ruleAdoption?.adopted !== true
                ) {
                  return;
                }

                const shadow = yield* decisionSvc.shadow(
                  buildDecisionTelemetryInput(legacyDecision, riskResult.approved),
                );
                // An adopted action was already priced by the rule core (and a
                // veto carries no verdict); re-gating it against the legacy
                // action's economics would score a verb nobody dispatched.
                const verdict = ruleAdoption?.adopted === true ? null : shadow.economics;
                const gate = evaluateEconomicsGate(
                  config.unitEconomicsGate,
                  verdict,
                  riskResult.approved,
                );
                if (gate.blocked && gate.reason !== null) {
                  riskResult = { approved: false, reason: gate.reason };
                }

                const enforced =
                  config.decisionEngine === "rules" && ruleAdoption?.adopted === true;
                yield* persistDecisionJournal(shadow, enforced);

                if (verdict !== null && verdict.blocked) {
                  logWarnOnlyEconomics(
                    config.unitEconomicsGate,
                    poolAddress,
                    decision.action,
                    verdict.reason,
                  );
                }
              });
            yield* recordDecisionTelemetry();

            if (!riskResult.approved) {
              const recordTailRiskRejection = (): Effect.Effect<void, Error> =>
                Effect.gen(function* () {
                  console.warn("Risk engine rejected", {
                    reason: riskResult.reason,
                    pool: poolAddress,
                  });
                  yield* sendAgentAlert(
                    "warning",
                    "risk_rejected",
                    `Risk gate rejected ${decision.action} on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ${riskResult.reason}`,
                    { pool, metrics, position: pos },
                  );
                  yield* alertSvc.sendAlert({
                    type: "risk_rejection",
                    severity: "warning",
                    message: `Risk gate rejected ${decision.action} on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ${riskResult.reason}`,
                    poolAddress,
                    ...(pos !== undefined ? { positionId: pos.positionId } : {}),
                    data: { action: decision.action, reason: riskResult.reason },
                  });
                  yield* audit
                    .recordDecision({
                      timestamp: Date.now(),
                      cycleId,
                      poolAddress,
                      action: decision.action,
                      confidence: decision.confidence,
                      reasoning: `[suppressed] ${decision.reasoning}`,
                      metrics,
                      riskResult,
                      executed: false,
                      paperTrading: config.paperTrading,
                    })
                    .pipe(Effect.ignore);
                  yield* memory
                    .upsert({
                      category: "warning",
                      content: `Decision rejected: ${riskResult.reason}. Action: ${decision.action}`,
                      poolAddress,
                    })
                    .pipe(Effect.ignore);

                  // Deterministic risk denials are sticky (drawdown pause, stop-loss, etc.).
                  // Arm backoff / circuit breaker for applied sync or queue proposals so
                  // the same doomed advisor response is not re-requested every scan.
                  // Queued proposals are rejected; transient execution failures still
                  // retry via finalize. A pure gate-crossing nudge is penalized only when
                  // it caused the denial — denials the deterministic decision would have
                  // received identically are not the advisor's fault.
                  const penalizeAppliedProposal = shouldPenalizeAppliedProposalDenial({
                    appliedAgentProposal,
                    preApplyDecision,
                    appliedDecision: decision,
                    isPreApplyRiskApproved: () =>
                      preApplyDecision !== undefined &&
                      risk.evaluate(preApplyDecision, riskCtx).approved,
                  });
                  yield* recordAppliedProposalRiskDenial(agentState, {
                    penalizeAdvisor: penalizeAppliedProposal,
                    appliedQueuedProposalId,
                    proposalBackoff,
                    recordCircuitFailure: penalizeAppliedProposal
                      ? (t) => getPoolCircuitBreaker(poolAddress).recordFailure(t)
                      : undefined,
                    poolAddress,
                    now: Date.now(),
                    backoff: {
                      baseMs: config.agentProposalBackoffBaseMs,
                      maxMs: config.agentProposalBackoffMaxMs,
                    },
                  });
                });
              yield* recordTailRiskRejection();
              finalDecisions.push(decision);
              continue;
            }

            const recordTailSignalSnapshot = () =>
              Effect.gen(function* () {
                // Any validated proposal that survives risk is a usable advisor response:
                // clear per-pool backoff and reset the breaker, including no-op echoes.
                recordAppliedProposalRiskApproval({
                  proposalValidated,
                  proposalBackoff,
                  recordCircuitSuccess: () => getPoolCircuitBreaker(poolAddress).recordSuccess(),
                  poolAddress,
                });

                if (decision.action === "EXIT") {
                  const pendingCooldown = yield* resolveExitCooldown(decision, pos);
                  if (pendingCooldown) {
                    yield* db.setPoolCooldown(pendingCooldown).pipe(Effect.ignore);
                  }
                }

                const signalTimestamp = Date.now();
                const signalSnapshotId = yield* db
                  .saveSignalSnapshot({
                    poolAddress,
                    timestamp: signalTimestamp,
                    feeIlRatio: metrics.feeIlRatio,
                    volumeAuthenticity: metrics.volumeAuthenticity,
                    binUtilization: metrics.binUtilization,
                    tvlUsd: pool.tvlUsd,
                    tvlVelocity: metrics.tvlVelocity,
                    volatilityStddev,
                    binStep: pool.binStep,
                    action: decision.action,
                    confidence: decision.confidence,
                  })
                  .pipe(Effect.orElseSucceed(() => null));
                return { signalTimestamp, signalSnapshotId };
              });
            const { signalTimestamp, signalSnapshotId } = yield* recordTailSignalSnapshot();

            // Execute
            let executed = false;
            let executionError: string | undefined = undefined;
            let executionSkipped = false;

            // F6: paper-trading validation gate — only blocks ENTER, runs only in live mode
            if (!config.paperTrading && decision.action === "ENTER") {
              const readTailPaperValidation = () =>
                Effect.gen(function* () {
                  const paperDays = yield* readPaperDays;
                  const validation = evaluatePaperValidation({
                    paperTrading: false,
                    paperDaysAccumulated: paperDays,
                    minDays: config.paperValidationMinDays,
                    enforce: config.paperValidationEnforce,
                  });
                  if (validation.warning) {
                    console.warn(`[paper-validation] ${validation.warning}`);
                  }
                  return validation;
                });
              const validation = yield* readTailPaperValidation();
              if (!validation.approved) {
                const recordTailPaperValidation = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    console.warn(
                      `[paper-validation] Blocking live ENTER on ${poolAddress} — ${validation.reason}`,
                    );
                    yield* memory
                      .upsert({
                        category: "warning",
                        content: `Paper validation gate blocked live ENTER on ${poolAddress}: ${validation.reason}`,
                        poolAddress,
                      })
                      .pipe(Effect.ignore);
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: decision.action,
                        confidence: decision.confidence,
                        reasoning: `[paper-validation] ${validation.reason}`,
                        metrics,
                        riskResult: { approved: false, reason: validation.reason },
                        executed: false,
                        paperTrading: false,
                      })
                      .pipe(Effect.ignore);
                  });
                yield* recordTailPaperValidation();
                finalDecisions.push(decision);
                continue;
              }
            }

            const shouldPaperExitGoLive = () =>
              config.paperTrading &&
              decision.action === "EXIT" &&
              pos?.positionPubKey &&
              config.paperModeExitLive;
            const paperExitShouldGoLive = shouldPaperExitGoLive();

            const logTailStrategyMode = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (decision.action === "ENTER" && config.entryStrategyType === "auto") {
                  console.info(
                    `[strategy-mode] auto resolved ${entryStrategyMode} for ${poolAddress}`,
                    {
                      volatilityStddev,
                      netDriftBins,
                    },
                  );
                }
                if (decision.action === "ENTER" && config.volatilityAdaptiveRanges) {
                  logger.info(`[adaptive-range] ${poolAddress} halfWidth=${rangeHalfWidth}`, {
                    volatilityStddev,
                    binStep: pool.binStep,
                    configuredBaseHalfWidth: config.entryRangeHalfWidthBins,
                  });
                }
              });
            yield* logTailStrategyMode();

            // Issue #170: batch wallet-reserve gate. In SOL-funded (autonomous
            // canary/live) mode the entry spends native SOL for its legs, and
            // without a batch-level budget the first 1-2 swaps of a qualifying
            // batch drain the wallet and every later entry fails
            // INSUFFICIENT_BALANCE_AFTER_SWAP — arming the execution_failures
            // safety pause and pausing the whole agent. Gate each live ENTER
            // against the per-cycle SOL budget (free ETH = wallet SOL minus gas
            // reserve, refreshed after every live mutation): entries that do not
            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
            // fit are SKIPPED as capacity-limited (audited, never counted as
            // execution failures), and the pool re-qualifies next cycle. Pools
            // are scanned in fee-APR-ranked order in market-scan mode, so the
            // budget funds the highest-APR qualifiers first.
            if (!config.paperTrading && solFundedEntryMode && decision.action === "ENTER") {
              const entrySizeUsd = decision.positionSizeUsd;
              if (entrySizeUsd !== undefined) {
                const neededLamports = estimateEntrySolLamports({
                  positionSizeUsd: entrySizeUsd,
                  nativePriceUsd: entryNativePriceUsd,
                  poolHasSolLeg: hasNativeSolLeg(pool),
                  // Non-native pools fund the entry from the HELD stablecoin leg
                  // (the adapter never swaps ETH into legs for them), so they
                  // consume no native ETH beyond gas — reserve the native budget
                  // only for pools that actually spend it.
                  solFunded: hasNativeSolLeg(pool),
                });
                if (!entrySolBudgetKnown || neededLamports > entrySolBudgetLamports) {
                  const recordTailCapacitySkip = (): Effect.Effect<void, Error> =>
                    Effect.gen(function* () {
                      const budgetHuman = entrySolBudgetKnown
                        ? (Number(entrySolBudgetLamports) / 1e18).toFixed(4)
                        : "unknown";
                      const neededHuman = (Number(neededLamports) / 1e18).toFixed(4);
                      const reason = `[wallet-reserve] free ETH ${budgetHuman} < needed ${neededHuman} — entry skipped (capacity-limited, not an error)`;
                      yield* audit
                        .recordDecision({
                          timestamp: Date.now(),
                          cycleId,
                          poolAddress,
                          action: "ENTER",
                          confidence: decision.confidence,
                          reasoning: reason,
                          metrics,
                          riskResult: { approved: false, reason },
                          executed: false,
                          paperTrading: config.paperTrading,
                        })
                        .pipe(Effect.ignore);
                      yield* memory
                        .upsert({
                          category: "warning",
                          content: `Entry skipped for ${poolAddress}: free ETH ${budgetHuman} < needed ${neededHuman} — wallet cannot fund the batch; skipped without retry backoff.`,
                          poolAddress,
                        })
                        .pipe(Effect.ignore);
                    });
                  yield* recordTailCapacitySkip();
                  // An applied queued proposal follows the failed-execution
                  // contract: retained (executed=false) for retry next cycle —
                  // capacity may free up (EXIT, fee accrual, top-up).
                  yield* finalizeAppliedProposal(
                    agentState,
                    appliedQueuedProposalId,
                    false,
                    decision.action,
                  );
                  finalDecisions.push(decision);
                  continue;
                }
                // Commit the estimate; the budget refreshes from chain after the
                // live mutation (or fails closed on read failure).
                entrySolBudgetLamports -= neededLamports;
              }
            }

            // True when this decision ran through the live executor and therefore
            // may have moved funds wallet<->position; only then do we re-read the
            // wallet so later pools in the same cycle don't double-count capital.
            let movedLiveFunds = false;
            // True only when the live mutation was an ENTER. A failed post-ENTER
            // re-read must block further entries this cycle (the deployed capital
            // is still in the stale balance → double-count); a failed post-EXIT
            // re-read is safe (stale balance under-counts → gates tighten).
            let movedLiveFundsFromEnter = false;
            const findTailAutonomousCandidateId = () =>
              autonomousExecution
                ? [...autonomousCandidates.values()].find(
                    (candidate) =>
                      candidate.poolAddress === poolAddress &&
                      (candidate.state === "eligible" || candidate.state === "entered"),
                  )?.id
                : undefined;
            const autonomousCandidateId = findTailAutonomousCandidateId();

            const dispatchTailExecution = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                if (paperExitShouldGoLive) {
                  console.warn(
                    `[PAPER] PAPER_MODE_EXIT_LIVE is enabled — executing live EXIT for ${poolAddress}`,
                  );
                  const liveResult = yield* executeLive(
                    {
                      adapter,
                      strategy,
                      db,
                      revenueConfigSvc,
                      trackedPositions,
                      nativePriceUsd: config.nativePriceUsd,
                      minNativeForEntryWei: config.minNativeForEntryWei,
                      minNativeForGasWei: config.minNativeForGasWei,
                      gasReservePct: config.gasReservePct,
                      entryMinRangePct: config.entryMinRangePct,
                      entryStrategyMode,
                      entryRangeHalfWidth: rangeHalfWidth,
                      reconcileRequestedPools,
                      memory,
                      unpricedExitWarnedPools,
                      ...(autonomousCandidateId !== undefined
                        ? { candidateId: autonomousCandidateId }
                        : {}),
                      ...(autonomousExecution ? { autonomous: autonomousExecution } : {}),
                    },
                    decision,
                    pool,
                    signalTimestamp,
                    signalSnapshotId ?? undefined,
                  );
                  executed = liveResult.executed;
                  executionError = liveResult.error;
                  movedLiveFunds = true;
                } else if (config.paperTrading) {
                  console.info("[PAPER] Would execute", {
                    action: decision.action,
                    pool: poolAddress,
                  });
                  const paperResult = yield* executePaper(
                    {
                      db,
                      trackedPositions,
                      strategy,
                      entryStrategyMode,
                      entryRangeHalfWidth: rangeHalfWidth,
                      paperGasCostUsd: config.paperGasCostUsd,
                    },
                    decision,
                    pool,
                    signalTimestamp,
                    signalSnapshotId ?? undefined,
                  );
                  executed = paperResult.executed;
                  executionError = paperResult.error;
                  // Paper swap dry-run: paper mode NEVER broadcasts, so the swap/unwrap
                  // calldata path (buildV3ExactInputSingleCalldataV2 + unwrapWETH9
                  // multicall) is otherwise never exercised by an ENTER. After a paper
                  // ENTER, quote+prepare+simulate the exit leg → native ETH through the
                  // REAL swap path and log the outcome. Non-blocking: a dry-run failure
                  // (e.g. no wallet/funds, or an unpriceable leg) never fails the paper
                  // ENTER — it only records what the live path would have done.
                  yield* paperSwapDryRun(adapter, decision, pool).pipe(Effect.ignore);
                } else if (config.autonomousTokenMode === "shadow" && decision.action !== "HOLD") {
                  executionSkipped = true;
                } else {
                  const liveResult = yield* executeLive(
                    {
                      adapter,
                      strategy,
                      db,
                      revenueConfigSvc,
                      trackedPositions,
                      nativePriceUsd: config.nativePriceUsd,
                      minNativeForEntryWei: config.minNativeForEntryWei,
                      minNativeForGasWei: config.minNativeForGasWei,
                      gasReservePct: config.gasReservePct,
                      entryMinRangePct: config.entryMinRangePct,
                      entryStrategyMode,
                      entryRangeHalfWidth: rangeHalfWidth,
                      reconcileRequestedPools,
                      memory,
                      unpricedExitWarnedPools,
                      ...(autonomousCandidateId !== undefined
                        ? { candidateId: autonomousCandidateId }
                        : {}),
                      ...(autonomousExecution ? { autonomous: autonomousExecution } : {}),
                    },
                    decision,
                    pool,
                    signalTimestamp,
                    signalSnapshotId ?? undefined,
                  );
                  executed = liveResult.executed;
                  executionError = liveResult.error;
                  movedLiveFunds = true;
                  movedLiveFundsFromEnter = decision.action === "ENTER";
                }
              });
            yield* dispatchTailExecution();

            const finalizeTailOutcome = (): Effect.Effect<void, Error> =>
              Effect.gen(function* () {
                const refreshTailWalletBalance = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    // After a SUCCESSFUL live ENTER/EXIT, funds moved wallet<->position but
                    // later pools still hold the cycle-top wallet capture (which includes
                    // the just-deployed/returned funds) alongside the already-updated
                    // trackedPositions — counting that capital twice. Re-read the wallet so
                    // the next pool's portfolioValue sees the post-mutation balance. The
                    // post-tx cache invalidation in the adapter guarantees a fresh chain
                    // read. REBALANCE moves no NET funds wallet<->position, so skip it.
                    // Paper cycles never refresh from chain — gated on !paperTrading so a
                    // hybrid live EXIT (PAPER_MODE_EXIT_LIVE) cannot replace the paper
                    // portfolio with real chain funds mid-cycle and size later paper pools
                    // against an unrelated wallet balance.
                    if (
                      !config.paperTrading &&
                      movedLiveFunds &&
                      executed &&
                      (decision.action === "ENTER" || decision.action === "EXIT")
                    ) {
                      lastWalletBalanceUsd = yield* adapter.getWalletBalanceUsd().pipe(
                        Effect.catch(() => {
                          if (movedLiveFundsFromEnter) {
                            // Fail closed: the new position is already in trackedPositions
                            // while the stale balance still counts its deployed capital, so
                            // later pools would double-count and breach the allocation cap.
                            // Block further entries until the next cycle re-reads the wallet.
                            liveEntriesBlockedRestOfCycle = true;
                            logger.warn(
                              "Wallet balance refresh failed after a live entry — blocking further entries this cycle",
                              { pool: poolAddress },
                            );
                          } else {
                            logger.warn(
                              "Wallet re-read after live execution failed; keeping cycle-top balance",
                              { pool: poolAddress },
                            );
                          }
                          return Effect.succeed(lastWalletBalanceUsd);
                        }),
                      );
                    }
                  });
                yield* refreshTailWalletBalance();

                const refreshTailSolBudget = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    // Issue #170: refresh the batch SOL budget from chain after ANY live
                    // ENTER/EXIT attempt — executed entries consumed SOL (committed below),
                    // a failed ENTER may still have landed a partial prep swap, and an
                    // EXIT may have returned SOL. The adapter invalidates balance caches
                    // after mutating txs, so this is one fresh read when funds moved and a
                    // cache hit otherwise. A failed read fails closed: budget 0 blocks
                    // further SOL-funded entries this cycle rather than over-committing.
                    if (!config.paperTrading && solFundedEntryMode && movedLiveFunds) {
                      entrySolBudgetLamports = yield* adapter.getNativeBalance().pipe(
                        Effect.map((lamports) => freeEntrySolLamports(lamports)),
                        Effect.orElseSucceed(() => 0n),
                      );
                      entrySolBudgetKnown = true;
                    }
                  });
                yield* refreshTailSolBudget();

                const recordTailAutonomousEntry = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    if (executed && decision.action === "ENTER" && autonomousExecution) {
                      const candidate = [...autonomousCandidates.values()].find(
                        (item) => item.poolAddress === poolAddress && item.state === "eligible",
                      );
                      if (candidate) {
                        const enteredCandidate = transitionCandidate(
                          candidate,
                          { kind: "entry_confirmed", occurredAt: Date.now() },
                          {
                            minHealthyScans: config.candidateMinHealthyScans,
                            minObservationMs: config.candidateMinObservationMs,
                          },
                        );
                        autonomousCandidates.set(enteredCandidate.id, enteredCandidate);
                        yield* db.saveTokenCandidate(enteredCandidate).pipe(Effect.ignore);
                      }
                    }
                  });
                yield* recordTailAutonomousEntry();

                const recordTailExecutionOutcome = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    if (decision.action !== "HOLD" && !executionSkipped) {
                      const recordTailExecutionFailure = (): Effect.Effect<void, Error> =>
                        Effect.gen(function* () {
                          if (executed) {
                            cycle.poolsExecuted++;
                            recordExecutionOutcome(true);
                            if (decision.action === "ENTER") sessionEntriesExecuted++;
                            else if (decision.action === "EXIT") sessionExitsExecuted++;
                          } else if (
                            // Issue #170: in SOL-funded mode, an ENTER failing on a funding
                            // condition (insufficient token balance after swap / insufficient
                            // SOL / insufficient USDC) is a wallet-capacity outcome, not an
                            // execution error — the batch wallet-reserve gate prevents the
                            // over-commitment that used to cause it, and what remains is a
                            // race or a small-wallet reality. It must NOT arm the
                            // execution_failures safety pause (which paused the whole agent
                            // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                            // for hours on a $54 wallet) and is not counted as a pool failure.
                            // The entry-failure backoff still arms below, so the pool is not
                            // retried for 30min-6h. Scoped to solFundedEntryMode: in plain
                            // live (USDC-funded) mode the batch gate does not run, so funding
                            // failures there keep their pause-breaker teeth.
                            !(
                              decision.action === "ENTER" &&
                              solFundedEntryMode &&
                              (isInsufficientTokenBalanceError(executionError) ||
                                // dp8 pre-broadcast mint simulation: the exact mint reverted
                                // (token restriction, fork NPM/PositionManager incompatib-
                                // ility) and the entry aborted BEFORE any swap/wrap/approve
                                // broadcast — zero gas, zero strays. A rejection, not an
                                // execution failure: counting it would arm the
                                // execution_failures pause every cycle the pool is re-decided
                                // (observed oscillation 2026-08-16), pausing the agent for a
                                // doomed-but-free rejection.
                                (executionError ?? "").includes(
                                  "mint simulation failed pre-broadcast",
                                ) ||
                                (executionError ?? "").includes("fell short pre-broadcast"))
                            )
                          ) {
                            cycle.poolsFailed++;
                            recordExecutionOutcome(false);
                          }
                        });
                      yield* recordTailExecutionFailure();
                    }
                  });
                yield* recordTailExecutionOutcome();
                const recordTailExitExecution = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    if (executed && decision.action === "EXIT") {
                      const candidate = [...autonomousCandidates.values()].find(
                        (item) => item.poolAddress === poolAddress && item.state === "entered",
                      );
                      if (candidate) {
                        const coolingCandidate = transitionCandidate(
                          candidate,
                          {
                            kind: "cooldown_started",
                            occurredAt: Date.now(),
                            cooldownUntil: Date.now() + config.oorCooldownMs,
                          },
                          {
                            minHealthyScans: config.candidateMinHealthyScans,
                            minObservationMs: config.candidateMinObservationMs,
                          },
                        );
                        autonomousCandidates.set(coolingCandidate.id, coolingCandidate);
                        yield* db.saveTokenCandidate(coolingCandidate).pipe(Effect.ignore);
                      }
                      // Follow-up 3655404926: record every executed EXIT (deterministic or
                      // agent-adjusted) so the redeploy pass cannot re-enter this pool the
                      // same cycle once the freed slot re-passes the position-count checks.
                      executedExitPools.add(poolAddress);
                      const recordTailLossCooldown = (): Effect.Effect<void, Error> =>
                        Effect.gen(function* () {
                          // Challenge loss cooldown (safety audit): a pool that realized a
                          // LOSS (trailing/drawdown exit) is barred from re-entry for
                          // CHALLENGE_LOSS_COOLDOWN_MS — its stale Krystal drawdown must not
                          // lure capital back while it is still crashing.
                          //
                          // `pos.realizedPnlUsd` is ALWAYS null on the in-memory record (it is
                          // only ever written to the DB row), so the old guard never armed and
                          // this map stayed empty. Derive the loss from the live mark instead,
                          // and stop gating it on CHALLENGE_MODE: a pool we just lost on is a
                          // pool we should not immediately re-enter in any mode.
                          const estimatedPnlUsd = pos
                            ? pos.currentValueUsd +
                              pos.cumulativeFeesClaimedUsd +
                              (pos.cumulativeRewardsClaimedUsd ?? 0) -
                              pos.depositedUsd
                            : 0;
                          if (pos && pos.depositedUsd > 0 && estimatedPnlUsd < 0) {
                            challengeLossCooldownUntil.set(
                              poolAddress,
                              Date.now() + (config.challengeLossCooldownMs ?? 6 * 3_600_000),
                            );
                            // Persist (pruned of expired entries) so a restart honors the bar.
                            const now = Date.now();
                            const pruned = Array.from(challengeLossCooldownUntil.entries()).filter(
                              ([, until]) => until > now,
                            );
                            yield* db
                              .setMetadata(
                                "challenge_loss_cooldowns",
                                JSON.stringify(Object.fromEntries(pruned)),
                              )
                              .pipe(Effect.ignore);
                          }
                        });
                      yield* recordTailLossCooldown();
                      yield* alertSvc.sendAlert({
                        type: "exit_executed",
                        severity: "critical",
                        message: `EXIT executed on ${pool.tokenXSymbol}/${pool.tokenYSymbol}: ${decision.reasoning}`,
                        poolAddress,
                        ...(pos !== undefined ? { positionId: pos.positionId } : {}),
                        data: {
                          reasoning: decision.reasoning,
                          paperTrading: config.paperTrading,
                          // Operator needs the money line on an exit: realized P&L (and
                          // fees) when the accounting recorded them.
                          realizedPnlUsd: pos?.realizedPnlUsd ?? null,
                          feesUsd: pos?.cumulativeFeesClaimedUsd ?? 0,
                        },
                      });
                    }
                  });
                yield* recordTailExitExecution();
                const recordTailEntryBackoff = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    if (
                      decision.action === "ENTER" &&
                      isInsufficientTokenBalanceError(executionError)
                    ) {
                      const backoff = nextEntryFailureBackoff(entryFailureBackoff.get(poolAddress));
                      entryFailureBackoff.set(poolAddress, backoff);
                      logger.warn("Entry suppressed after insufficient token balance", {
                        pool: poolAddress,
                        retryAfterMs: backoff.nextAttemptAt - Date.now(),
                        failures: backoff.failures,
                      });
                    } else if (decision.action === "ENTER" && executed) {
                      entryFailureBackoff.delete(poolAddress);
                      // Follow-up 3655404934: the candidate captured this pool's normal entry
                      // size BEFORE the overlay; `full` mode can enlarge and execute it. Sync
                      // the FINAL executed size (post-overlay, post-risk-cap) back onto the
                      // candidate so the redeploy widened-size guard compares against the
                      // position really opened, not a stale pre-overlay figure.
                      const executedSizeUsd = decision.positionSizeUsd;
                      if (executedSizeUsd !== undefined) {
                        const redeployCandidate = idleRedeployCandidates.find(
                          (c) => c.poolAddress === poolAddress,
                        );
                        if (redeployCandidate)
                          redeployCandidate.normalEntrySizeUsd = executedSizeUsd;
                      }
                    }
                  });
                yield* recordTailEntryBackoff();

                const finalizeTailDecision = (): Effect.Effect<void, Error> =>
                  Effect.gen(function* () {
                    // Risk-rejected paths reject/drop the proposal before this point.
                    // Paper-validation-blocked and failed executions retain for retry.
                    yield* finalizeAppliedProposal(
                      agentState,
                      appliedQueuedProposalId,
                      executed,
                      decision.action,
                    );

                    // Audit after execution
                    yield* audit
                      .recordDecision({
                        timestamp: Date.now(),
                        cycleId,
                        poolAddress,
                        action: decision.action,
                        confidence: decision.confidence,
                        reasoning: decision.reasoning,
                        metrics,
                        riskResult,
                        executed,
                        error: executionError,
                        paperTrading: config.paperTrading,
                      })
                      .pipe(Effect.ignore);

                    // Threshold evolution: increment counter on EXIT, try evolve at interval
                    if (decision.action === "EXIT" && executed) {
                      yield* incrementEvolutionCount.pipe(Effect.ignore);
                      yield* tryEvolveThresholds.pipe(Effect.ignore);
                    }

                    if (
                      executed &&
                      (decision.action === "ENTER" ||
                        decision.action === "EXIT" ||
                        decision.action === "REBALANCE")
                    ) {
                      // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
                      const trigger =
                        decision.action.toLowerCase() as AgentRuntimeCheckin["trigger"];
                      yield* maybeSendAgentCheckin(trigger).pipe(Effect.ignore);
                    }

                    finalDecisions.push(decision);
                  });
                yield* finalizeTailDecision();
              });
            yield* finalizeTailOutcome();
          }

          return finalDecisions;
        });
      return yield* runDecisionTail();
    });

  // ─── Periodic fee claiming ─────────────────────────────────────────────────

  const { claimAllFees } = createFeeExecution({
    adapter,
    db,
    memory,
    config,
    trackedPositions,
    revenueConfig: revenueConfigSvc,
    alerts: alertSvc,
    persist,
    reportCollectedFees,
  });

  // ─── Run initial cycle and schedule ────────────────────────────────────────

  yield* memory.initialize().pipe(Effect.ignore);

  // Run first cycle
  yield* runScanCycle();

  let shuttingDown = false;
  const runScheduledCycle = Effect.gen(function* () {
    if (shuttingDown) return;
    if (reconcileRequestedPools.size > 0) {
      logger.warn("Reconciling pools flagged by failed atomic rebalances", {
        pools: [...reconcileRequestedPools],
      });
    }
    const reconcileResult = yield* reconcilePositions(adapter, db, memory, trackedPositions, [
      ...new Set([
        ...approvedPoolAddresses,
        ...marketScanPools,
        ...autonomousCandidatePoolAddresses,
      ]),
    ]);
    reconcileRequestedPools.clear();
    refreshPoolsToScan(reconcileResult);
    yield* claimAllFees();
    yield* checkForAutoUpdate(config, db);
    // Persist rotation confirmations (rules 7+9): the consecutive-observation
    // counts must survive restarts — an in-memory-only map would re-arm
    // rotation on a single good cycle after every reboot.
    if (rotationConfirmationsDirty) {
      for (const [pairKey, obsCount] of rotationConfirmations) {
        yield* db.saveRotationObservation(pairKey, obsCount).pipe(Effect.ignore);
      }
      rotationConfirmationsDirty = false;
    }
    yield* runScanCycle();
    yield* assessMarketStressLoggingOnly();
    yield* assessLvrEdgeLoggingOnly();
  }).pipe(
    // The cycle body is typed `never`-failing, so the only way a cycle can
    // report a problem is a defect (a thrown error). `catchCause` keeps the
    // log line meaningful and lets the scheduler survive instead of dying.
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        console.error("Cycle error:", Cause.squash(cause));
      }),
    ),
  );

  const schedulerFiber = yield* Effect.forkChild(
    Effect.forever(Effect.sleep(config.scanIntervalMs).pipe(Effect.andThen(runScheduledCycle))),
  );
  // The signal handlers run outside the effect runtime, so the shutdown fork
  // must be handed the live context explicitly (a bare runFork would rebuild
  // an empty one and lose every service it needs).
  const shutdownContext = yield* Effect.context<never>();

  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`Received ${signal} — shutting down`);
    // Report a final "stopped" heartbeat so Telegram /status does not keep serving
    // a stale "running" until the 30-minute KV TTL expires. Awaited inline (with a
    // hard timeout) BEFORE process.exit so the fetch is not killed mid-flight; the
    // per-cycle "running" report stays fire-and-forget.
    let pnl = 0;
    for (const p of trackedPositions.values()) {
      pnl +=
        p.currentValueUsd +
        p.cumulativeFeesClaimedUsd +
        p.cumulativeRewardsClaimedUsd -
        p.depositedUsd;
    }
    const shutdownPositions = Array.from(trackedPositions.values());
    const shutdownStatus = buildOperatorStatus({
      source: "cloud",
      running: false,
      version: getCurrentVersion(),
      dbPath: process.env.SQLITE_DB_PATH ?? null,
      uptimeMs: Date.now() - programStartTime,
      scanCount,
      lastCycleAt: Date.now(),
      portfolio: portfolioStatusFromPositions(shutdownPositions, lastWalletBalanceUsd),
      positions: positionStatusesFromRecords(shutdownPositions, new Map()),
    });
    Effect.runForkWith(shutdownContext)(
      Fiber.interrupt(schedulerFiber).pipe(
        Effect.andThen(agent.disconnect()),
        Effect.andThen(
          postEngineStatus(
            "stopped",
            trackedPositions.size,
            pnl,
            undefined,
            undefined,
            undefined,
            undefined,
            shutdownStatus,
          ).pipe(Effect.timeout("4 seconds"), Effect.ignore),
        ),
        Effect.ensuring(Effect.sync(() => process.exit(0))),
      ),
    );
  };

  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));

  return yield* Fiber.join(schedulerFiber);
});
