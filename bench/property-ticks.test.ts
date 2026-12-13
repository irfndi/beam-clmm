// Alignment/domain properties for the adapter tick-range builders —
// siblings of the range-floor property that found domain-clamp bugs
// (bench/property-contracts.test.ts). The Uniswap SDK Position ctor
// rejects unaligned or out-of-domain ticks (TICK_LOWER/TICK_UPPER), so
// every builder must return usable ticks: spacing-aligned, strictly
// ordered, within [-887272, 887272].
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  usableTickRangeOverride,
  tickRangeAround,
  singleSidedTickRange,
} from "../engine/adapter-service.js";

const NUM_RUNS = 200;
const MIN_TICK = -887272;
const MAX_TICK = 887272;
const SPACINGS = [1, 10, 60, 200] as const;

function assertUsable(tickLower: number, tickUpper: number, spacing: number): void {
  expect(Number.isInteger(tickLower)).toBe(true);
  expect(Number.isInteger(tickUpper)).toBe(true);
  expect(Math.abs(tickLower % spacing)).toBe(0);
  expect(Math.abs(tickUpper % spacing)).toBe(0);
  expect(tickLower).toBeLessThan(tickUpper);
  expect(tickLower).toBeGreaterThanOrEqual(MIN_TICK);
  expect(tickUpper).toBeLessThanOrEqual(MAX_TICK);
}

describe("property: usableTickRangeOverride outputs usable ticks", () => {
  it("aligned, ordered, in-domain for arbitrary bounds (or {} when unordered)", () => {
    const arb = fc.record({
      lower: fc.integer({ min: -1_000_000, max: 1_000_000 }),
      upper: fc.integer({ min: -1_000_000, max: 1_000_000 }),
      spacing: fc.constantFrom(...SPACINGS),
    });
    fc.assert(
      fc.property(arb, (v) => {
        const out = usableTickRangeOverride(v.lower, v.upper, v.spacing);
        if ("tickLower" in out) {
          assertUsable(out.tickLower, out.tickUpper, v.spacing);
        } else {
          expect(v.lower).toBeGreaterThanOrEqual(v.upper);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("property: tickRangeAround outputs usable ticks", () => {
  it("aligned, ordered, in-domain around any active tick in the domain", () => {
    const arb = fc.record({
      tick: fc.oneof(
        fc.constantFrom(MIN_TICK, MAX_TICK, 0),
        fc.integer({ min: MIN_TICK, max: MAX_TICK }),
      ),
      spacing: fc.constantFrom(...SPACINGS),
      rangeBps: fc.integer({ min: 1, max: 10_000 }),
    });
    fc.assert(
      fc.property(arb, (v) => {
        const out = tickRangeAround(v.tick, v.spacing, v.rangeBps);
        assertUsable(out.tickLower, out.tickUpper, v.spacing);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("property: singleSidedTickRange outputs usable ticks on the right side", () => {
  it("aligned/ordered/in-domain, and strictly above (token0) or below (token1) the active tick away from domain edges", () => {
    // SAFETY: constantFrom with literal union args yields exactly that union.
    const arb = fc.record({
      tick: fc.integer({ min: MIN_TICK, max: MAX_TICK }),
      spacing: fc.constantFrom(...SPACINGS),
      side: fc.constantFrom("token0", "token1") as fc.Arbitrary<"token0" | "token1">,
      width: fc.integer({ min: 0, max: 5000 }),
    });
    fc.assert(
      fc.property(arb, (v) => {
        const out = singleSidedTickRange({
          tickCurrent: v.tick,
          tickSpacing: v.spacing,
          tickLower: v.tick,
          tickUpper: v.tick + v.width,
          side: v.side,
        });
        assertUsable(out.tickLower, out.tickUpper, v.spacing);
        const maxUsable = Math.floor(MAX_TICK / v.spacing) * v.spacing;
        const minUsable = Math.ceil(MIN_TICK / v.spacing) * v.spacing;
        if (v.side === "token0" && v.tick < maxUsable - v.spacing) {
          expect(out.tickLower).toBeGreaterThan(v.tick);
        }
        if (v.side === "token1" && v.tick > minUsable + v.spacing) {
          expect(out.tickUpper).toBeLessThanOrEqual(v.tick);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
