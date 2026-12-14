import { fallback, http } from "viem";
import type { AppConfig } from "./config-service.js";

/**
 * Shared RPC transport construction (provider pooling): ONE ordered,
 * deduped endpoint list used by every RPC client — adapter public reads,
 * wallet broadcasts, and the token-risk prober (which previously bypassed
 * the fallback chain with a single-URL client, silently degrading every
 * safety verdict to fail-open on a primary 429).
 *
 * Semantics: primary-first viem `fallback()` — transports are tried in
 * order, so quota is spent on the primary until it errors. Per-endpoint
 * http retry is fixed at 1; `retryCount` is the fallback-level pass count
 * (RPC_RETRY_COUNT), bounding total attempts at retryCount × endpoints
 * instead of the previous multiplicative per-http retries. Single-endpoint
 * configs keep the legacy per-http retry behavior.
 *
 * Keyed URLs (provider keys in path/query) are secrets: they live only in
 * the host env file, never in the committed pm2 file, and error messages
 * pass through `redactSecretsInMessage` before logging.
 */

export function dedupeRpcUrls(urls: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    const trimmed = url.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Parse a comma-separated endpoint/key list env value: trimmed, non-empty,
 *  deduped preserving first occurrence. Shared by the stats-provider pools
 *  (Krystal bases, DefiLlama endpoints, GeckoTerminal lanes). */
export function splitEndpointList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return dedupeRpcUrls(raw.split(","));
}

/** Ordered endpoint pool from resolved config (plural list wins, then the
 *  compat singular fields), deduped preserving first occurrence. */
export function rpcUrlsFromConfig(
  config: Pick<AppConfig, "rpcUrl" | "rpcFallbackUrls" | "rpcUrls">,
): string[] {
  return dedupeRpcUrls([...(config.rpcUrls ?? []), config.rpcUrl, ...config.rpcFallbackUrls]);
}

export function buildRpcTransport(urls: ReadonlyArray<string>, retryCount?: number) {
  const pool = dedupeRpcUrls(urls);
  const fallbackRetryCount = Math.max(0, Math.floor(retryCount ?? 4));
  if (pool.length === 1) {
    // Single endpoint: keep the legacy per-http retry semantics.
    return http(pool[0], { timeout: 45_000, retryCount: fallbackRetryCount });
  }
  return fallback(
    pool.map((url) => http(url, { timeout: 45_000, retryCount: 1 })),
    { retryCount: fallbackRetryCount },
  );
}
