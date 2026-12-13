// BEAM_CHAIN is read at module load (engine/chain-registry.ts), so the
// fail-fast behavior can only be observed in a fresh subprocess: a typo'd
// BEAM_CHAIN previously fell back to Base with a warning, which on a live
// wallet means trading one chain's addresses with another chain's key.
import { describe, it, expect } from "vitest";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_URL = pathToFileURL(path.join(REPO_ROOT, "engine/chain-registry.ts")).href;

function importRegistry(beamChain: string): { exitCode: number; stderr: string } {
  const proc = Bun.spawnSync(["bun", "-e", `import "${REGISTRY_URL}"; console.log("ok");`], {
    cwd: REPO_ROOT,
    env: { ...process.env, BEAM_CHAIN: beamChain },
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

describe("BEAM_CHAIN guard", () => {
  it("throws on an unknown chain instead of silently selecting Base", () => {
    const result = importRegistry("bogus-chain");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('unknown BEAM_CHAIN="bogus-chain"');
  });

  it("loads normally for a registered chain", () => {
    expect(importRegistry("base").exitCode).toBe(0);
    expect(importRegistry("robinhood").exitCode).toBe(0);
  });
});
