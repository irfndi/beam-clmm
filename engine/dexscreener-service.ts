// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- JSON parser predicates are the I/O boundary for this keyless API.
import { createLogger } from "./logger.js";
import type { PoolState } from "./types.js";
import { ACTIVE_CHAIN_ID } from "./chain-registry.js";

/**
 * DexScreener — keyless pool-stats tier between DefiLlama and GeckoTerminal
 * in the resolveStatsStage order (krystal > defillama > dexscreener >
 * geckoterminal > heuristic).
 *
 * Why: truly keyless (no API key), 300 req/min published budget (10×
 * GeckoTerminal's 30/min), reachable from datacenter IPs (live-verified
 * 2026-12 from a residential and VPS-like egress), and — unlike Krystal
 * (403 from datacenters) and DefiLlama yields (Base v3 only, free tier
 * being deprecated) — it covers BOTH registered chains including
 * Robinhood (4663), live-verified via `/latest/dex/pairs/robinhood/...`.
 *
 * Honesty contract (same as GeckoTerminal): DexScreener publishes NO fee
 * field, so fees are MODELED as `volume24h × binStep-derived base fee`.
 * Tagged `statsSource: "dexscreener"` — volume/TVL measured
 * (`isMeasuredStatsSource`), fees NOT fee-measured
 * (`isFeeMeasuredStatsSource` stays false), so fee/IL gates skip it.
 *
 * Join: exact `pairAddress` match against the requested pool (the pairs
 * endpoint is queried by pool address, and the response is re-validated
 * case-insensitively) — no fuzzy matching, never another pool's stats.
 */

const logger = createLogger("dexscreener");

const DEFAULT_BASE_URL = "https://api.dexscreener.com";
const REQUEST_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 120_000;
const FAILURE_BACKOFF_MS = 60_000;
const CACHE_MAX_ENTRIES = 512;

export interface DexScreenerPoolStats {
  readonly tvlUsd: number | null;
  readonly volume24hUsd: number;
  readonly volume5mUsd: number | null;
  readonly fees24hUsd: number;
  readonly basePriceUsd: number | null;
  readonly quotePriceUsd: number | null;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface DexScreenerFetchOptions {
  readonly endpoint?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

/** DexScreener chain slug for a chain id, or null when uncovered. */
export function dexScreenerChainSlug(chainId: number): string | null {
  if (chainId === 8453) return "base";
  if (chainId === 4663) return "robinhood";
  return null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parse one `/latest/dex/pairs/{chain}/{pair}` payload for `poolAddress`.
 * Returns null on any shape drift, wrong pair, or non-positive
 * liquidity/volume (dead/wash data must never tag a pool measured).
 * `baseFeeRate` is the pool's binStep-derived base-fee fraction; fees are
 * modeled from real volume, exactly like the GeckoTerminal tier.
 */
export function parseDexScreenerPair(
  raw: unknown,
  poolAddress: string,
  baseFeeRate: number,
): DexScreenerPoolStats | null {
  if (!isObject(raw)) return null;
  const pairs = raw["pairs"];
  if (!Array.isArray(pairs)) return null;
  const pair = pairs.find(
    (p) =>
      isObject(p) &&
      typeof p["pairAddress"] === "string" &&
      p["pairAddress"].toLowerCase() === poolAddress.toLowerCase(),
  );
  if (!isObject(pair)) return null;

  const readSubObject = (key: string): Record<string, unknown> | null =>
    isObject(pair[key]) ? pair[key] : null;
  const liquidity = readSubObject("liquidity");
  const tvlUsd = liquidity === null ? null : readFiniteNumber(liquidity["usd"]);
  if (tvlUsd === null || tvlUsd <= 0) return null;

  const volume = readSubObject("volume");
  const volume24hUsd = volume === null ? null : readFiniteNumber(volume["h24"]);
  if (volume24hUsd === null || volume24hUsd <= 0) return null;
  const volume5mUsd = volume === null ? null : readFiniteNumber(volume["m5"]);

  const basePriceUsd = readFiniteNumber(pair["priceUsd"]);
  const priceNative = readFiniteNumber(pair["priceNative"]);
  const quotePriceUsd =
    basePriceUsd !== null && priceNative !== null && priceNative > 0
      ? basePriceUsd / priceNative
      : null;

  return {
    tvlUsd,
    volume24hUsd,
    volume5mUsd,
    fees24hUsd: volume24hUsd * baseFeeRate,
    basePriceUsd,
    quotePriceUsd,
  };
}

/**
 * Replace heuristic tvl/volume/fees with DexScreener values. Mirrors
 * `enrichPoolFromGecko` but tags `statsSource: "dexscreener"`: volume/TVL
 * are measured; fees are a binStep model on real volume (DexScreener
 * publishes no fee field), so fee-driven gates must skip this source via
 * `isFeeMeasuredStatsSource`.
 */
export function enrichPoolFromDexScreener(
  pool: PoolState,
  stats: DexScreenerPoolStats,
): PoolState {
  const tvlUsd = stats.tvlUsd;
  const aprAnnualizedPct =
    tvlUsd !== null && tvlUsd > 0 && stats.fees24hUsd > 0
      ? ((stats.fees24hUsd * 365) / tvlUsd) * 100
      : pool.apr;
  return {
    ...pool,
    tvlUsd: tvlUsd !== null && tvlUsd > 0 ? tvlUsd : pool.tvlUsd,
    volume24hUsd: stats.volume24hUsd,
    volume5mUsd: stats.volume5mUsd ?? pool.volume5mUsd,
    fees24hUsd: stats.fees24hUsd,
    apr: aprAnnualizedPct,
    hasFarm: null,
    farmAprPct: null,
    statsSource: "dexscreener",
  };
}

interface CacheEntry {
  readonly at: number;
  readonly stats: DexScreenerPoolStats | null;
}

const statsCache = new Map<string, CacheEntry>();

export function clearDexScreenerCache(): void {
  statsCache.clear();
}

function resolveBaseUrl(override?: string): string {
  const base = (override ?? process.env.DEXSCREENER_API_URL ?? DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  return base.length > 0 ? base : DEFAULT_BASE_URL;
}

/**
 * Measured-ish stats for one pool from DexScreener, or null. NEVER throws.
 * Cached per pool (2 min success / 60 s failure backoff) so a failing or
 * rate-limited endpoint is not hammered per pool per cycle; stale entries
 * are served only within their TTL window, never past it.
 */
export async function getDexScreenerPoolStats(
  poolAddress: string,
  baseFeeRate: number,
  options: DexScreenerFetchOptions = {},
): Promise<DexScreenerPoolStats | null> {
  const slug = dexScreenerChainSlug(ACTIVE_CHAIN_ID);
  if (slug === null) return null;
  const key = poolAddress.toLowerCase();
  const now = Date.now();
  const cached = statsCache.get(key);
  if (cached !== undefined) {
    const ttl = cached.stats === null ? FAILURE_BACKOFF_MS : CACHE_TTL_MS;
    if (now - cached.at < ttl) return cached.stats;
    statsCache.delete(key);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${resolveBaseUrl(options.endpoint)}/latest/dex/pairs/${slug}/${poolAddress}`;
  let stats: DexScreenerPoolStats | null = null;
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) {
      stats = parseDexScreenerPair(await response.json(), poolAddress, baseFeeRate);
    } else {
      logger.warn("DexScreener pair fetch rejected", { status: response.status });
    }
  } catch (err) {
    logger.warn("DexScreener pair fetch failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (statsCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = statsCache.keys().next().value;
    if (oldest !== undefined) statsCache.delete(oldest);
  }
  statsCache.set(key, { at: Date.now(), stats });
  return stats;
}
