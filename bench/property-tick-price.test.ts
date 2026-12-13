// Differential property: the adapter's floating-point tick→price
// conversions vs the Uniswap SDK's exact integer TickMath. Catches
// precision/formula drift on the conversion every mark and range uses.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { TickMath } from "@uniswap/v3-sdk";
import { tickToPrice, sqrtPriceX96ToPrice } from "../engine/adapter-service.js";

const NUM_RUNS = 200;
const MIN_TICK = -887272;
const MAX_TICK = 887272;

describe("differential: tick price conversions vs SDK TickMath", () => {
  it("tickToPrice matches (sqrtRatioAtTick/2^96)^2 within 1e-9 relative over the full domain", () => {
    const arb = fc.oneof(
      fc.constantFrom(MIN_TICK, MAX_TICK, 0, -1, 1),
      fc.integer({ min: MIN_TICK, max: MAX_TICK }),
    );
    fc.assert(
      fc.property(arb, (tick) => {
        const sdkSqrt = TickMath.getSqrtRatioAtTick(tick);
        const sdkPrice = (Number(sdkSqrt.toString()) / 2 ** 96) ** 2;
        const ours = tickToPrice(tick);
        expect(Number.isFinite(ours)).toBe(true);
        const relErr = Math.abs(ours - sdkPrice) / sdkPrice;
        expect(relErr).toBeLessThan(1e-9);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("sqrtPriceX96ToPrice inverts the SDK sqrt ratio at sampled ticks", () => {
    const arb = fc.integer({ min: MIN_TICK, max: MAX_TICK });
    fc.assert(
      fc.property(arb, (tick) => {
        const sdkSqrt = TickMath.getSqrtRatioAtTick(tick);
        const viaSqrt = sqrtPriceX96ToPrice(BigInt(sdkSqrt.toString()));
        const direct = tickToPrice(tick);
        const relErr = Math.abs(viaSqrt - direct) / direct;
        expect(relErr).toBeLessThan(1e-9);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("tickToPrice is strictly increasing in tick", () => {
    const arb = fc.integer({ min: MIN_TICK, max: MAX_TICK - 1 });
    fc.assert(
      fc.property(arb, (tick) => {
        expect(tickToPrice(tick + 1)).toBeGreaterThan(tickToPrice(tick));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
