import { describe, it, expect } from "vitest";
import { dedupeRpcUrls, rpcUrlsFromConfig } from "../engine/rpc-transport.js";

describe("dedupeRpcUrls", () => {
  it("trims, drops empties, dedupes preserving first occurrence", () => {
    expect(dedupeRpcUrls([" https://a.example ", "", "https://b.example", "https://a.example"])).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(dedupeRpcUrls([])).toEqual([]);
  });
});

describe("rpcUrlsFromConfig pooling order", () => {
  it("plural pool wins in order, singular primary deduped into it", () => {
    expect(
      rpcUrlsFromConfig({
        rpcUrl: "https://primary.example",
        rpcFallbackUrls: ["https://fb1.example"],
        rpcUrls: ["https://key1.example", "https://key2.example"],
      }),
    ).toEqual([
      "https://key1.example",
      "https://key2.example",
      "https://primary.example",
      "https://fb1.example",
    ]);
  });

  it("falls back to [rpcUrl, ...fallbacks] when rpcUrls absent (fixtures)", () => {
    expect(
      rpcUrlsFromConfig({
        rpcUrl: "https://primary.example",
        rpcFallbackUrls: ["https://fb1.example", "https://primary.example"],
      }),
    ).toEqual(["https://primary.example", "https://fb1.example"]);
  });
});
