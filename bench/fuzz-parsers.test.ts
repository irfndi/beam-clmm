// Parser fuzzing: untrusted JSON/strings (agent responses, exchange APIs)
// must NEVER crash or hang the scan cycle — decode to a typed result or a
// typed error, always. A throw/defect here kills the whole cycle, so these
// properties treat any unexpected throw or defect as failure.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { Effect } from "effect";
import { parseProposalResponse, ProposalParseError } from "../engine/proposal-schema.js";
import { buildUniverse } from "../engine/defillama-service.js";
import { parseKrystalPool } from "../engine/krystal-service.js";
import { compareVersions } from "../engine/update-utils.js";
import type { ActionType } from "../engine/types.js";

const NUM_RUNS = 300;
const ACTIONS: ReadonlyArray<ActionType> = ["HOLD", "ENTER", "REBALANCE", "EXIT"];

describe("fuzz: parseProposalResponse never defects on arbitrary input", () => {
  it("yields a well-formed proposal or a ProposalParseError, nothing else", () => {
    // Arbitrary garbage AND near-valid JSON mutations (reach the decoder's
    // field validation, not just the JSON tokenizer).
    const arb = fc.oneof(
      fc.string({ maxLength: 400 }),
      fc
        .tuple(
          fc.string({ maxLength: 40 }),
          fc.string({ maxLength: 40 }),
          fc.string({ maxLength: 120 }),
        )
        .map(([pre, action, rest]) => `${pre}{"action":${action},"confidence":${rest}}`),
    );
    fc.assert(
      fc.property(arb, (raw) => {
        const result = Effect.runSync(Effect.result(parseProposalResponse(raw, "HOLD")));
        if (result._tag === "Success") {
          const p = result.success;
          expect(ACTIONS).toContain(p.action);
          expect(p.poolAddress.length).toBeGreaterThan(0);
          expect(Number.isFinite(p.confidence)).toBe(true);
          expect(p.expiresAt).toBeGreaterThan(p.proposedAt);
          // Executable params are action-scoped (schema strips cross-action keys).
          if (p.positionSizeUsd !== undefined) {
            expect(p.action).toBe("ENTER");
            expect(p.positionSizeUsd).toBeGreaterThanOrEqual(0);
          }
          if (p.rebalanceParams !== undefined) {
            expect(p.action).toBe("REBALANCE");
          }
        } else {
          expect(result.failure).toBeInstanceOf(ProposalParseError);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("fuzz: buildUniverse tolerates arbitrary payloads", () => {
  it("always returns a Map of well-formed keys/rows", () => {
    fc.assert(
      fc.property(fc.anything({ maxDepth: 4 }), (payload) => {
        const byKey = buildUniverse(payload, "Base");
        expect(byKey).toBeInstanceOf(Map);
        for (const [key, rows] of byKey) {
          expect(key).toContain("|");
          for (const row of rows) {
            expect(Number.isFinite(row.tvlUsd) && row.tvlUsd > 0).toBe(true);
            expect(Number.isFinite(row.volume24hUsd) && row.volume24hUsd > 0).toBe(true);
            expect(Number.isFinite(row.apyBasePct)).toBe(true);
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("fuzz: parseKrystalPool tolerates arbitrary payloads", () => {
  it("returns null or finite stats with positive TVL", () => {
    fc.assert(
      fc.property(fc.anything({ maxDepth: 4 }), (raw) => {
        const stats = parseKrystalPool(raw);
        if (stats !== null) {
          expect(Number.isFinite(stats.tvlUsd) && stats.tvlUsd > 0).toBe(true);
          for (const v of [
            stats.volume24hUsd,
            stats.feeUsd24h,
            stats.apr,
            stats.drawdown24h,
            stats.priceVolatility,
          ]) {
            expect(Number.isFinite(v)).toBe(true);
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("fuzz: compareVersions is total (value or TypeError, never hang/other)", () => {
  it("returns -1/0/1 antisymmetrically, or throws TypeError for invalid semver", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), fc.string({ maxLength: 60 }), (a, b) => {
        let forward: number;
        try {
          forward = compareVersions(a, b);
        } catch (err) {
          expect(err).toBeInstanceOf(TypeError);
          return;
        }
        expect([-1, 0, 1]).toContain(forward);
        expect(compareVersions(b, a)).toBe(-forward);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
