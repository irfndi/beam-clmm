#!/usr/bin/env bun
// Formal-verification gate for verification/BeamDecision.tla (Everystate
// TLA+ checker, pinned below; no Java/TLC). Verifies the real spec, then
// mutation-checks it: for each GATE marker in the spec, a copy with that
// conjunct deleted must violate exactly the invariant named in
// verification/expectations.json. A guard that can be deleted without
// breaking its invariant is not guarding anything.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verificationDir = path.join(repoRoot, "verification");
const specPath = path.join(verificationDir, "BeamDecision.tla");
const cfgPath = path.join(verificationDir, "BeamDecision.cfg");
const expectations = JSON.parse(
  readFileSync(path.join(verificationDir, "expectations.json"), "utf8"),
);
const everystate = `everystate@${expectations.everystate}`;

function runChecker(spec, cfg) {
  const proc = Bun.spawnSync(
    ["bunx", everystate, "-json", "-deadlock", "-config", cfg, spec],
    { cwd: repoRoot },
  );
  const stdout = new TextDecoder().decode(proc.stdout);
  const start = stdout.indexOf("{");
  if (start === -1) {
    throw new Error(`everystate produced no JSON for ${spec}: ${stdout} ${proc.stderr}`);
  }
  return { exitCode: proc.exitCode ?? -1, result: JSON.parse(stdout.slice(start)) };
}

const specLines = readFileSync(specPath, "utf8").split("\n");
const markers = specLines
  .map((line) => /GATE:([a-z-]+)/.exec(line)?.[1])
  .filter((marker) => marker !== undefined);
const expectedMarkers = Object.keys(expectations.mutants);
const byName = (a, b) => a.localeCompare(b);
if (JSON.stringify([...markers].sort(byName)) !== JSON.stringify([...expectedMarkers].sort(byName))) {
  console.error(
    `GATE markers in spec (${markers.join(",")}) != expectations.json (${expectedMarkers.join(",")})`,
  );
  process.exit(1);
}

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? "ok" : "FAIL"} ${label} ${detail}`);
  if (!ok) failures++;
};

const real = runChecker(specPath, cfgPath);
check(
  "real spec",
  real.result.status === expectations.real,
  `status=${real.result.status} distinct=${real.result.distinct}`,
);

for (const marker of expectedMarkers) {
  const mutantLines = specLines.filter((line) => !line.includes(`GATE:${marker}`));
  if (mutantLines.length !== specLines.length - 1) {
    check(`mutant ${marker}`, false, "marker line count != 1");
    continue;
  }
  const dir = mkdtempSync(path.join(tmpdir(), `beam-mutant-${marker}-`));
  try {
    const mutantSpec = path.join(dir, "BeamDecision.tla");
    writeFileSync(mutantSpec, mutantLines.join("\n") + "\n");
    const mutant = runChecker(mutantSpec, cfgPath);
    const expected = expectations.mutants[marker];
    check(
      `mutant ${marker}`,
      mutant.result.status === "invariant" && mutant.result.name === expected,
      `expected ${expected}, got status=${mutant.result.status} name=${mutant.result.name ?? "-"}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`${failures} verification check(s) failed`);
  process.exit(1);
}
console.log("all verification checks passed");
