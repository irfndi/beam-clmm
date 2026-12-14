// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- JSON parser predicates are the I/O boundary for the configured signal feed.
import { Effect, Layer } from "effect";
import { ConfigService } from "./config-service.js";
import { CopySignalService } from "./services.js";
import type { AgentDecision } from "./types.js";
import { createLogger } from "./logger.js";
import { retryEffectWithBackoff } from "./adapter-retry.js";

const logger = createLogger("copy-signals");
const MAX_BOOST = 0.05;
const WALLET_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type CopySignalObservation = {
  readonly wallet: string;
  readonly poolAddress: string;
  readonly action: "ENTER" | "HOLD" | "REBALANCE";
  readonly confidence: number;
  readonly observedAt: number;
  readonly signature?: string;
};

export type CopySignalApi = {
  readonly getBoost: (poolAddress: string, now: number) => Effect.Effect<CopySignalResult, never>;
};

export type CopySignalResult = {
  readonly boost: number;
  readonly wallets: ReadonlyArray<string>;
  readonly ignored: number;
};

type CopySignalConfig = {
  readonly enabled: boolean;
  readonly endpoint: string;
  readonly wallets: ReadonlyArray<string>;
  readonly staleMs: number;
  readonly maxBoost: number;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function copySignalValues(raw: unknown): ReadonlyArray<unknown> {
  if (Array.isArray(raw)) return raw;
  if (isObject(raw) && Array.isArray(raw["signals"])) return raw["signals"];
  return [];
}

function parseCopyWallet(value: Record<string, unknown>): string | null {
  const wallet = value["wallet"];
  if (typeof wallet !== "string") return null;
  if (!WALLET_PATTERN.test(wallet)) return null;
  return wallet;
}

function parseCopyPoolAddress(value: Record<string, unknown>): string | null {
  const poolAddress = value["poolAddress"];
  if (typeof poolAddress !== "string") return null;
  if (poolAddress.length === 0) return null;
  return poolAddress;
}

function parseCopyAction(value: Record<string, unknown>): CopySignalObservation["action"] | null {
  const action = value["action"];
  if (action === "ENTER" || action === "HOLD" || action === "REBALANCE") return action;
  return null;
}

function parseCopyConfidence(value: Record<string, unknown>): number | null {
  const confidence = value["confidence"];
  if (typeof confidence !== "number") return null;
  if (!Number.isFinite(confidence)) return null;
  if (confidence < 0 || confidence > 1) return null;
  return confidence;
}

function parseCopyObservedAt(value: Record<string, unknown>): number | null {
  const observedAt = value["observedAt"];
  if (typeof observedAt !== "number") return null;
  if (!Number.isFinite(observedAt)) return null;
  return observedAt;
}

function parseSingleCopySignal(value: unknown): CopySignalObservation | null {
  if (!isObject(value)) return null;
  const wallet = parseCopyWallet(value);
  if (wallet === null) return null;
  const poolAddress = parseCopyPoolAddress(value);
  if (poolAddress === null) return null;
  const action = parseCopyAction(value);
  if (action === null) return null;
  const confidence = parseCopyConfidence(value);
  if (confidence === null) return null;
  const observedAt = parseCopyObservedAt(value);
  if (observedAt === null) return null;
  const baseObservation = {
    wallet,
    poolAddress,
    action,
    confidence,
    observedAt,
  } satisfies CopySignalObservation;
  const signature = value["signature"];
  if (typeof signature === "string") return { ...baseObservation, signature };
  return baseObservation;
}

export function parseCopySignalPayload(raw: unknown): ReadonlyArray<CopySignalObservation> {
  const values = copySignalValues(raw);
  const observations: CopySignalObservation[] = [];
  for (const value of values) {
    const obs = parseSingleCopySignal(value);
    if (obs) observations.push(obs);
  }
  return observations;
}

export function applyCopySignalBoost(
  decision: AgentDecision,
  result: CopySignalResult,
  maxBoost = MAX_BOOST,
): AgentDecision {
  if (decision.action === "EXIT" || result.boost <= 0) return decision;
  const boost = Math.min(Math.max(result.boost, 0), maxBoost);
  return {
    ...decision,
    confidence: Math.min(1, decision.confidence + boost),
    reasoning: `${decision.reasoning} [copy-signal +${boost.toFixed(3)} from ${result.wallets.length} wallet(s)]`,
  };
}

const fetchSignals = (config: CopySignalConfig) =>
  retryEffectWithBackoff(
    Effect.tryPromise({
      try: () =>
        fetch(config.endpoint, { signal: AbortSignal.timeout(10_000) }).then((response) => {
          if (!response.ok) throw new Error(`copy-signal HTTP ${response.status}`);
          return response.json();
        }),
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    }),
    { maxRetries: 2 },
  );

export const CopySignalLive = Layer.effect(
  CopySignalService,
  Effect.gen(function* () {
    const config = yield* ConfigService;
    const settings: CopySignalConfig = {
      enabled: config.copySignalsEnabled ?? false,
      endpoint: config.copySignalsEndpoint ?? "",
      wallets: config.copySignalWallets ?? [],
      staleMs: config.copySignalsStaleMs ?? 900_000,
      maxBoost: config.copySignalsMaxBoost ?? MAX_BOOST,
    };
    // Fetch the signal feed at most once per staleness window instead of once
    // per pool per cycle; the raw feed is shared by every pool in the cycle.
    let cachedFeed: { readonly fetchedAt: number; readonly raw: unknown } | null = null;
    // Negative cache: a failed fetch suppresses refetches for this long, so a
    // down endpoint isn't retried (with backoff) once per pool per cycle.
    let feedFailedAt = 0;
    const NEGATIVE_CACHE_MS = 60_000;
    const getBoost = (poolAddress: string, now: number): Effect.Effect<CopySignalResult, never> => {
      if (!settings.enabled || settings.endpoint.length === 0 || settings.wallets.length === 0) {
        return Effect.succeed({ boost: 0, wallets: [], ignored: 0 });
      }
      const fetchFeed = (): Effect.Effect<unknown, Error> =>
        fetchSignals(settings).pipe(
          Effect.map((raw) => {
            cachedFeed = { fetchedAt: now, raw };
            feedFailedAt = 0;
            return raw;
          }),
        );
      const feed =
        cachedFeed !== null && now - cachedFeed.fetchedAt < settings.staleMs
          ? Effect.succeed(cachedFeed.raw)
          : feedFailedAt > 0 && now - feedFailedAt < NEGATIVE_CACHE_MS
            ? Effect.succeed(cachedFeed?.raw ?? null)
            : fetchFeed();
      return feed.pipe(
        Effect.map((raw) => {
          const allowed = new Set(settings.wallets);
          const seen = new Set<string>();
          const observations = parseCopySignalPayload(raw);
          const valid = observations.filter((signal) => {
            const key = `${signal.wallet}:${signal.poolAddress}:${signal.action}:${signal.signature ?? `${signal.wallet}:${signal.poolAddress}:${signal.observedAt}`}`;
            const accepted =
              signal.poolAddress === poolAddress &&
              allowed.has(signal.wallet) &&
              now - signal.observedAt >= 0 &&
              now - signal.observedAt <= settings.staleMs &&
              !seen.has(key);
            seen.add(key);
            return accepted;
          });
          const wallets = [...new Set(valid.map((signal) => signal.wallet))];
          return {
            boost: Math.min(settings.maxBoost, wallets.length > 0 ? MAX_BOOST : 0),
            wallets,
            ignored: observations.length - valid.length,
          };
        }),
        Effect.catch((error) =>
          Effect.sync(() => {
            feedFailedAt = now;
            logger.warn("Copy-signal fetch failed; continuing without boost", {
              error: String(error),
            });
            return { boost: 0, wallets: [], ignored: 0 };
          }),
        ),
      );
    };
    return { getBoost } satisfies CopySignalApi;
  }),
);
