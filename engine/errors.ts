/* oxlint-disable */
import { Data } from "effect";
import type { EntryPreparationOutcome } from "./services.js";

export class ConfigError extends Data.TaggedError("ConfigError")<{
  readonly message: string;
  readonly issues?: ReadonlyArray<{ readonly path: string; readonly message: string }>;
}> {}

export class AdapterError extends Data.TaggedError("AdapterError")<{
  readonly message: string;
  readonly poolAddress?: string;
  readonly cause?: unknown;
}> {}

export class MemoryError extends Data.TaggedError("MemoryError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class RiskError extends Data.TaggedError("RiskError")<{
  readonly message: string;
  readonly reason: string;
}> {}

export class BlacklistError extends Data.TaggedError("BlacklistError")<{
  readonly message: string;
  readonly poolAddress?: string;
}> {}

export class ScreenerError extends Data.TaggedError("ScreenerError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class AuditError extends Data.TaggedError("AuditError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class DiscoverPoolsError extends Data.TaggedError("DiscoverPoolsError")<{
  readonly message: string;
  /** Host label only (e.g. "mainnet.base.org") — never the raw RPC URL,
   *  which may embed a provider key once keyed endpoints are configured. */
  readonly endpointHost: string;
  readonly status?: number;
  readonly cause?: unknown;
}> {}

export class EntryPrepError extends Data.TaggedError("EntryPrepError")<{
  readonly code:
    | "PRICE_UNAVAILABLE"
    | "SWAP_QUOTE_FAILED"
    | "SWAP_TRANSACTION_FAILED"
    | "INSUFFICIENT_BALANCE_AFTER_SWAP"
    | "INSUFFICIENT_USDC_BALANCE"
    | "BALANCE_READ_FAILED"
    | "NO_WALLET";
  readonly message: string;
  readonly poolAddress?: string;
  readonly cause?: unknown;
  readonly partialPreparation?: EntryPreparationOutcome;
}> {}

export class PersistenceContractError extends Data.TaggedError("PersistenceContractError")<{
  readonly entity: "token_candidate" | "execution_operation" | "settlement_job";
  readonly field: "state" | "operation_type" | "status" | "destination_asset";
  readonly value: string;
}> {}

/**
 * Redact secrets from an error/log message: query/header credentials,
 * bearer/basic tokens, userinfo, and — critically for keyed RPC URLs —
 * URL paths/queries (provider keys live in the path, e.g.
 * `https://…alchemy.com/v2/<KEY>`). URLs keep only scheme://host[:port];
 * a bare root path is preserved. This is the single chokepoint every
 * adapter error message should pass through before logging (keyed RPC
 * URLs must never reach logs/audit/error reports).
 */
export function redactSecretsInMessage(message: string): string {
  return message
    .replace(/([?&](?:api[-_]?key|token|authorization)=)[^&\s]+/gi, "$1***")
    .replace(/((?:bearer|basic|digest|token)\s+)[^\s]+/gi, "$1***")
    .replace(/\b(x-api-(?:key|token|secret)|x-auth-token)\s*[:=]\s*[^\s,;]+/gi, "$1: ***")
    .replace(/\b(authorization)\s*[:=]\s*[^\r\n]+/gi, "$1: ***")
    .replace(
      /(?<![?&])(["']?(?:api[-_]?key|secret|password|token|authorization)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
      "$1***",
    )
    .replace(
      /(https?:\/\/)([^/\s"'<>\])]+)((?:\/[^\s"'<>\])]*)?)/g,
      (_match, scheme: string, authority: string, rest: string) => {
        const host = authority.slice(authority.lastIndexOf("@") + 1);
        return rest === "" || rest === "/" ? `${scheme}${host}` : `${scheme}${host}/…`;
      },
    );
}

// Effect.tryPromise wraps rejections in UnknownException, whose `message` is a
// generic "An error has occurred" wrapper — `String(err)` renders only that
// wrapper and hides the real failure (e.g. "Gateway 1008: ..."). Walk the `.cause`
// chain to the deepest non-empty Error message; fall back to `String(err)` when the
// chain holds no Error with a message. A `seen` set guards self-referential causes.
export function underlyingErrorMessage(err: unknown): string {
  let deepest: string | null = null;
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error && current.message.length > 0) {
      deepest = current.message;
    }
    current = "cause" in current ? Reflect.get(current, "cause") : undefined;
  }
  if (deepest !== null) return redactSecretsInMessage(deepest);
  return redactSecretsInMessage(err instanceof Error ? err.message : String(err));
}
/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/no-reflect-get */
