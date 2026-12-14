export type AutonomousTokenMode = "off" | "shadow" | "canary" | "live";

export type SettlementAsset = "ETH";

export type TokenCandidateState =
  | "discovered"
  | "observing"
  | "eligible"
  | "entered"
  | "cooling_down"
  | "rejected";

export type ExecutionOperationType = "entry" | "exit" | "rollback" | "settlement";

/** Only these are ever written (program.ts execution paths). The former
 *  `prepared`/`submitted`/`retryable` members were never produced — removed
 *  from the type in #19; the DB CHECK still accepts them for compatibility
 *  and the parser maps any legacy row to `planned`. */
export type ExecutionOperationStatus = "planned" | "confirmed" | "failed";

export type SettlementJobStatus =
  | "pending"
  | "prepared"
  | "submitted"
  | "confirmed"
  | "retryable"
  | "terminal";

export interface TokenCandidateRecord {
  readonly id: string;
  readonly walletAddress: string;
  readonly agentInstanceId: string;
  readonly poolAddress: string;
  readonly tokenMint: string;
  readonly state: TokenCandidateState;
  readonly healthyScanCount: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly eligibleAt: number | null;
  readonly enteredAt: number | null;
  readonly cooldownUntil: number | null;
  readonly rejectionReason: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ExecutionOperationRecord {
  readonly id: string;
  readonly walletAddress: string;
  readonly agentInstanceId: string;
  readonly candidateId: string | null;
  readonly positionId: string | null;
  readonly poolAddress: string;
  readonly tokenMint: string;
  readonly operationType: ExecutionOperationType;
  readonly status: ExecutionOperationStatus;
  readonly amountAtomic: string | null;
  readonly txSignature: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SettlementJobRecord {
  readonly id: string;
  readonly walletAddress: string;
  readonly agentInstanceId: string;
  readonly positionId: string;
  readonly poolAddress: string;
  readonly tokenMint: string;
  readonly amountAtomic: string;
  readonly destinationAsset: SettlementAsset;
  readonly status: SettlementJobStatus;
  readonly attempts: number;
  readonly nextRetryAt: number | null;
  readonly txSignature: string | null;
  readonly confirmedOutputAtomic: string | null;
  readonly outputUsd: number | null;
  readonly executionCostUsd: number | null;
  readonly finalizedAt: number | null;
  readonly realizedPnlUsd: number | null;
  readonly expiresAt: number;
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SafetyPauseRecord {
  readonly walletAddress: string;
  readonly agentInstanceId: string;
  readonly reason: string;
  readonly triggeredAt: number;
  readonly resolvedAt: number | null;
}

// ─── Pool & Bin ──────────────────────────────────────────────────────────────

export interface BinData {
  binId: number;
  price: number;
  reserveX: bigint;
  reserveY: bigint;
  liquiditySupply: bigint;
}

export interface BinArray {
  lowerBinId: number;
  upperBinId: number;
  bins: BinData[];
  activeBinId: number;
  binStep?: number;
  /**
   * False when per-bin reserves were NOT fetched from on-chain bin arrays
   * (e.g. the SDK call failed). Metrics must treat bin-derived signals as
   // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
   * "unknown" rather than fabricating them. Undefined is treated as known
   * for backward compatibility with stored snapshots and test fixtures.
   */
  reservesKnown?: boolean | undefined;
}

export interface PoolState {
  address: string;
  tokenX: string;
  tokenY: string;
  tokenXSymbol: string;
  tokenYSymbol: string;
  tvlUsd: number;
  volume24hUsd: number;
  volume5mUsd?: number | null | undefined;
  fees24hUsd: number;
  apr: number;
  activeBinId: number;
  binStep: number;
  currentPrice: number;
  /** Raw token0/token1 precision and USD marks captured with the pool state. */
  tokenXDecimals?: number | undefined;
  tokenYDecimals?: number | undefined;
  tokenXPriceUsd?: number | undefined;
  tokenYPriceUsd?: number | undefined;
  timestamp: number;
  /**
   * On-chain pool liquidity (wei units; raw uint128 from the pool contract /
   * v4 PoolManager). Exposed for the ENTER gate's dead-pool check: a pool
   * with zero liquidity is a shell — the mint SDK invariant throws
   * ZERO_LIQUIDITY at execute time, wasting a live attempt. Undefined when
   * the read did not populate it (fallback/unresolved pools).
   */
  liquidity?: bigint | undefined;
  /**
   * Where tvl/volume/fees came from, in resolution order:
   * "datapi" > "krystal" > "geckoterminal" > "heuristic". "datapi" = real
   * Meteora Data API values (legacy, chain-specific); "krystal" = MEASURED
   * on-chain fee income + TVL from the Krystal LP explorer (verified against
   * raw v4 Swap events — the only measured-fee source on Robinhood Chain);
   * "geckoterminal" = real GeckoTerminal 24h volume + reserve TVL with fees
   * derived from real volume × the pool's base-fee rate (modeled);
   * "heuristic" = on-chain reserves × price with modeled turnover
   * (FABRICATED volume/fees, last-resort safety net only). Volume-authenticity
   * and the fee/IL ratio are only meaningful for non-heuristic stats; gates
   * skip them when heuristic.
   */
  statsSource?:
    | "datapi"
    | "krystal"
    | "defillama"
    | "dexscreener"
    | "geckoterminal"
    | "heuristic"
    | undefined;
  /**
   * 24h drawdown % (negative) from the Krystal LP explorer — the challenge
   * strategy's risk term (IL proxy). Only set when statsSource is "krystal".
   */
  drawdown24h?: number | null | undefined;
  /**
   * 24h price volatility % from the Krystal LP explorer — drives range width
   * selection. Only set when statsSource is "krystal".
   */
  priceVolatility?: number | null | undefined;
  /**
   * Whether the pool has an LM farm, from the Data API's `has_farm`. Only set
   * when statsSource is "datapi"; undefined otherwise (unknown).
   */
  hasFarm?: boolean | null | undefined;
  /**
   * Farm reward APR (annualized percent) from the Data API's `farm_apr`.
   * Null/undefined when the pool has no farm or the APR is unknown.
   */
  farmAprPct?: number | null | undefined;
}

/**
 * Whether a pool's tvl/volume/fees came from a MEASURED source. Datapi and
 * Krystal carry measured fee/TVL data, while GeckoTerminal carries measured
 * volume/TVL with modeled fees; "heuristic" is fabricated and undefined
 * (a fixture/legacy pool that was never enriched) is treated the same — unverified.
 * Fail-closed: the volume/fee gates and the paper-accrual gate act ONLY on a
 * measured source, so fabricated values can never silently pass a gate. In
 * production the adapter always tags raw pools "heuristic", so this is exactly
 * equivalent to `statsSource !== "heuristic"` over {datapi, krystal,
 * geckoterminal, heuristic} — the positive form additionally fails closed on
 * undefined.
 */
export function isMeasuredStatsSource(
  source: PoolState["statsSource"],
): source is "datapi" | "krystal" | "defillama" | "dexscreener" | "geckoterminal" {
  return (
    source === "datapi" ||
    source === "krystal" ||
    source === "defillama" ||
    source === "dexscreener" ||
    source === "geckoterminal"
  );
}

/**
 * Fee-measured sources: the producer measured real per-pool fee income
 * (datapi legacy, krystal on-chain feeUsd, defillama apyBase-derived).
 * GeckoTerminal volume/TVL are real but its CL fees are a binStep base-rate
 * MODEL (pool_fee_percentage is null), so geckoterminal is excluded here
 * even though `isMeasuredStatsSource` includes it. Single definition for
 * the fee/IL known-flag, paper fee accrual, and replay fee gates — these
 * previously each re-implemented (and drifted) this set.
 */
export function isFeeMeasuredStatsSource(source: string | undefined): boolean {
  return source === "datapi" || source === "krystal" || source === "defillama";
}

export interface PoolSnapshot {
  poolAddress: string;
  timestamp: number;
  activeBinId: number;
  tvlUsd: number;
  volume24hUsd: number;
  fees24hUsd: number;
  apr: number;
  currentPrice: number;
  /** Token metadata required to convert raw pool ratios into USD replay marks. */
  tokenXAddress?: string | undefined;
  tokenYAddress?: string | undefined;
  tokenXDecimals?: number | undefined;
  tokenYDecimals?: number | undefined;
  tokenXPriceUsd?: number | undefined;
  tokenYPriceUsd?: number | undefined;
  binStep: number;
  tokenXSymbol: string;
  tokenYSymbol: string;
  binArray: BinArray;
  /**
   * Where the snapshot's tvl/volume/fees came from — persisted so a replay tick
   * keeps the live stats-source trust model (a `datapi` snapshot replays as
   * `datapi` and the measured-fee-rate authenticity gate applies; an
   * `heuristic`/unknown snapshot replays gate-off). Optional at the type level
   * because legacy capture sites (and the off-limits live capture in program.ts)
   * may omit it; the DB layer normalizes an omitted value to `"heuristic"` on
   * write and always restores a concrete member, so NO replayed tick is left
   * `undefined`. Conservative fail-closed default: a snapshot whose provenance
   // SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
   * was never recorded is treated as fabricated (`heuristic`), NOT datapi.
   */
  statsSource?:
    | "datapi"
    | "krystal"
    | "defillama"
    | "dexscreener"
    | "geckoterminal"
    | "heuristic"
    | undefined;
  /**
   * Krystal 24h drawdown (negative = down), persisted at capture time so a
   * backtest can replay the live rotation's drawdown exit without
   * reconstructing it from price history. Optional/legacy: older snapshots
   * predate the column and carry null.
   */
  drawdown24h?: number | null | undefined;
}

export interface PoolMetrics {
  pool: PoolState;
  binArray: BinArray;
  tvlVelocity: number; // % change in TVL over last N intervals
  feeIlRatio: number;
  volumeAuthenticity: number; // 0–1 score (0 when unknown)
  binUtilization: number; // active bins / total bins (0 when unknown)
  /** False when volume/fees are heuristic estimates — auth gates must skip. */
  readonly volumeAuthenticityKnown: boolean;
  /**
   * True ONLY for the datapi source, which measures real per-pool fees. False
   * for geckoterminal (pool_fee_percentage is null for every CL pool, so gecko
   * fees are a binStep base-rate MODEL on real volume, not measured) and for
   * heuristic (fabricated volume AND fees). When false, every consumer of the
   * ratio skips it: the fee/IL EXIT gate and all three ENTER gates (the
   * [fee-il-gate] floor, the ×1.5 candidate requirement, and the
   * weightedEntryScore fee term). The modeled ratio can OVERSTATE economics
   * (the Data API exposes per-pool baseFeePct the generic model ignores), so it
   * is EXCLUDED — neither forcing an exit nor blocking/gating entry.
   */
  readonly feeIlRatioKnown: boolean;
  /** False when real per-bin reserves were unavailable — util gates must skip. */
  readonly binUtilizationKnown: boolean;
  /**
   * Farm reward APR (annualized percent) for scoring. Null when the pool has
   * no farm or farm status is unknown (heuristic stats); a farm pool with an
   * unknown APR reports 0 (known farm, no current reward rate).
   */
  readonly farmAprPct: number | null;
}

/** Recent price reference used to estimate impermanent loss from drift. */
export interface PriceDriftContext {
  readonly previousPrice?: number | undefined;
  readonly previousTimestamp?: number | undefined;
}

// ─── Signal Staging ──────────────────────────────────────────────────────────

export interface SignalSnapshot {
  readonly poolAddress: string;
  readonly timestamp: number;
  readonly feeIlRatio: number;
  readonly volumeAuthenticity: number;
  readonly binUtilization: number;
  readonly tvlUsd: number;
  readonly tvlVelocity: number;
  readonly volatilityStddev: number;
  readonly binStep: number;
  readonly action: ActionType;
  readonly confidence: number;
}

// ─── Position ────────────────────────────────────────────────────────────────

export interface Position {
  id: string;
  poolAddress: string;
  poolName: string;
  /** Token mints (lowercase) — required for USD marks of the position legs. */
  tokenX?: string;
  tokenY?: string;
  lowerBinId: number;
  upperBinId: number;
  liquidityShares: bigint;
  /**
   * Unclaimed owed fees (v3 positions() tokensOwed0/1; v4 not readable on
   * this PM). A liquidity-0 position can still hold owed fees — reconcile
   * logs them when dropping a shell so they are never silently abandoned.
   */
  tokensOwedX?: bigint;
  tokensOwedY?: bigint;
  depositedUsd: number;
  currentValueUsd: number;
  unrealizedPnlUsd: number;
  feesEarnedUsd: number;
  openedAt: number;
}

// ─── Agent Decision ───────────────────────────────────────────────────────────

export type ActionType = "HOLD" | "REBALANCE" | "EXIT" | "ENTER";

// ─── DLMM entry strategy modes (Meteora StrategyType) ───────────────────────

/**
 * Concrete Meteora DLMM deposit distribution for position creation:
 * - `spot` — uniform across the range (StrategyType.Spot).
 * - `curve` — concentrated around the active bin (StrategyType.Curve); suits
 *   calm, mean-reverting pools.
 * - `bidask` — weighted toward the range edges (StrategyType.BidAsk); suits
 *   trending / one-sided-leaning deployment.
 */
export type EntryStrategyMode = "spot" | "curve" | "bidask";

/**
 * ENTRY_STRATEGY_TYPE config value. `auto` resolves per pool from recent
 * volatility/trend metrics in the decision loop (see recommendStrategyMode);
 * anything else is used as-is. Default: `spot`.
 */
export type EntryStrategyType = EntryStrategyMode | "auto";

// SAFETY: this assertion is applied to a value whose producer and invariant are controlled by this code path.
/** How a live entry was funded, as executed by the adapter. */
export type EntryDepositMode = "two-sided" | "single-sided-x" | "single-sided-y";

export interface RebalanceParams {
  newLowerBinId: number;
  newUpperBinId: number;
  slippageBps: number;
}

interface AgentDecisionBase {
  poolAddress: string;
  confidence: number;
  reasoning: string;
  /**
   * Identity of the position this decision targets (live: the on-chain
   * position pubkey; paper: the synthetic `paper-…` id). Undefined for
   * pool-level decisions — ENTERs for a new position and the default
   * positionless HOLD. EXIT/REBALANCE/HOLD decisions on a held position
   * always carry it so execution and accounting hit the right row when a
   * pool holds multiple positions.
   */
  positionId?: string | undefined;
}

export interface HoldDecision extends AgentDecisionBase {
  action: "HOLD";
}

export interface EnterDecision extends AgentDecisionBase {
  action: "ENTER";
  /** Entry size in USD. Required: construction sites must size the entry
   *  (execution sizing computes it upstream, never as a fallback here). */
  positionSizeUsd: number;
}

export interface RebalanceDecision extends AgentDecisionBase {
  action: "REBALANCE";
  rebalanceParams: RebalanceParams;
}

export interface ExitDecision extends AgentDecisionBase {
  action: "EXIT";
}

export type AgentDecision = HoldDecision | EnterDecision | RebalanceDecision | ExitDecision;

/** Position this decision targets, when it targets one (all verbs). */
export function decisionPositionId(decision: AgentDecision): string | undefined {
  return decision.positionId;
}

/** Entry size for ENTER decisions; undefined for every other verb. */
export function enterSizeUsd(decision: AgentDecision): number | undefined {
  return decision.action === "ENTER" ? decision.positionSizeUsd : undefined;
}

/** Rebalance range for REBALANCE decisions; undefined otherwise. */
export function rebalanceParamsOf(decision: AgentDecision): RebalanceParams | undefined {
  return decision.action === "REBALANCE" ? decision.rebalanceParams : undefined;
}

// ─── Agent Proposals ───────────────────────────────────────────────────────────

export type AgentProposalMode = "veto" | "suggest" | "supervised" | "full";

/**
 * Untrusted agent ingress, deliberately NOT the AgentDecision union: fields
 * stay flat/optional here and `evaluateAgentProposal` gates validate them
 * before a per-variant AgentDecision is built. Schema required-ness does not
 * change with the union (proposal-schema.ts untouched).
 */
export interface AgentProposal {
  action: ActionType;
  poolAddress: string;
  confidence: number;
  reasoning: string;
  rebalanceParams?: RebalanceParams;
  positionSizeUsd?: number;
  positionId?: string | undefined;
  readonly proposalId: string;
  readonly proposedAt: number;
  readonly expiresAt: number;
  readonly source: "sync-prompt" | "http-queue";
  readonly originalAction?: ActionType;
  readonly originalConfidence?: number;
  readonly status: "pending" | "approved" | "rejected" | "executed";
}

/**
 * Retention deadline for approved/executed proposals (#19): a human approval
 * arriving near the TTL must not be silently discarded, so approved (and the
 * executed audit row) live for 4× their original TTL window instead of
 * expiring at `expiresAt` like pending rows. Bounded, so `approved_exists`
 * cannot pin a pool forever.
 */
export function proposalRetentionDeadline(proposal: AgentProposal): number {
  const ttlMs = Math.max(0, proposal.expiresAt - proposal.proposedAt);
  return proposal.proposedAt + ttlMs * 4;
}

export interface AgentPolicySnapshot {
  readonly mode: AgentProposalMode;
  readonly proposalsQueued: number;
  readonly lastProposalAt: number | null;
  readonly badProposalBackoffUntil: number | null;
  readonly circuitBreakerOpen: boolean;
  readonly hardCaps: {
    readonly maxPositionSizePct: number;
    readonly maxRebalanceRangeBins: number;
    readonly minProposalConfidence: number;
    readonly proposalStaleMs: number;
  };
}

export interface ProposalValidationResult {
  readonly valid: boolean;
  readonly reason?: string;
  readonly adjustedDecision?: AgentDecision;
}

// ─── Risk ─────────────────────────────────────────────────────────────────────

export interface RiskResult {
  approved: boolean;
  reason: string;
  adjustedSizeUsd?: number;
}

// ─── Memory ──────────────────────────────────────────────────────────────────

export type MemoryCategory = "pattern" | "warning" | "outcome";

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  content: string;
  poolAddress?: string | undefined;
  outcome?: "profit" | "loss" | "neutral" | undefined;
  pnlUsd?: number | undefined;
  confidence?: number | undefined;
  createdAt: number;
  expiresAt: number;
}

// ─── Agent Cycle ──────────────────────────────────────────────────────────────

export interface AgentCycle {
  cycleId: string;
  startedAt: number;
  completedAt?: number;
  poolsScanned: number;
  poolsDecided: number;
  poolsExecuted: number;
  poolsFailed: number;
  decisions: AgentDecision[];
  totalGasCostSol: number;
  paperTrading: boolean;
}

// ─── Backtest ─────────────────────────────────────────────────────────────────

export interface BacktestResult {
  poolAddress: string;
  startDate: number;
  endDate: number;
  initialValueUsd: number;
  finalValueUsd: number;
  totalFeesUsd: number;
  totalIlUsd: number;
  netPnlUsd: number;
  totalRebalances: number;
  /** Completed ENTER→EXIT cycles during the replay window. */
  roundTrips: number;
  /** Peak-to-trough equity drawdown as a fraction of peak (0–1). */
  maxDrawdownPct: number;
  winRate: number;
  sharpeRatio: number;
  /** Fraction of held ticks where active bin was inside the position range (0–1). */
  timeInRangePct: number;
}

// ─── Signal Weights (Darwinian weighting) ────────────────────────────────────

export interface SignalWeights {
  readonly feeIlRatio: number;
  readonly volumeAuthenticity: number;
  readonly binUtilization: number;
  readonly tvlUsd: number;
  readonly tvlVelocity: number;
  readonly updatedAt: number;
}

// ─── Pool Cooldown ──────────────────────────────────────────────────────────

export interface PoolCooldown {
  readonly poolAddress: string;
  readonly cooldownUntil: number;
  readonly reason: string;
  readonly consecutiveOorExits: number;
}
