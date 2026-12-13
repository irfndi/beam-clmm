// State archive/restore tooling (issue #23): VACUUM INTO snapshot +
// SHA-256 manifest + integrity/row-count verification, exercised as
// subprocesses exactly as an operator would run them.
import { describe, it, expect, afterEach } from "vitest";
import { Database } from "bun:sqlite";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO_ROOT, "scripts/archive-state.ts");

function runScript(args: string[], cwd: string) {
  const proc = Bun.spawnSync(["bun", SCRIPT, ...args], { cwd });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

describe("archive-state export/verify", () => {
  let testDir: string | null = null;

  afterEach(() => {
    if (testDir !== null) {
      rmSync(testDir, { recursive: true, force: true });
      testDir = null;
    }
  });

  it("exports a consistent snapshot with manifest and verifies it; corruption is detected", () => {
    testDir = mkdtempSync(path.join(tmpdir(), "beam-archive-"));
    const dbPath = path.join(testDir, "base.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE positions (id TEXT PRIMARY KEY);
      INSERT INTO positions VALUES ('p1'), ('p2'), ('p3');
      CREATE TABLE audit (id TEXT PRIMARY KEY);
      INSERT INTO audit VALUES ('a1');
      CREATE TABLE settlement_jobs (id TEXT PRIMARY KEY);
    `);
    db.close();

    const outDir = path.join(testDir, "archives", "snap1");
    const exported = runScript(["export", "--out", outDir, dbPath], testDir);
    expect(exported.exitCode, exported.stderr).toBe(0);

    const manifestPath = path.join(outDir, "manifest.json");
    expect(existsSync(manifestPath)).toBe(true);
    // SAFETY: manifest shape is produced by scripts/archive-state.ts under test.
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      archives: Array<{ file: string; integrity: string; tables: Record<string, number> }>;
      files: Array<{ file: string }>;
    };
    expect(manifest.archives).toHaveLength(1);
    expect(manifest.archives[0]!.integrity).toBe("ok");
    expect(manifest.archives[0]!.tables.positions).toBe(3);
    expect(manifest.archives[0]!.tables.audit).toBe(1);
    expect(manifest.archives[0]!.tables.settlement_jobs).toBe(0);
    expect(manifest.files.some((f) => f.file === "pm2.ecosystem.config.cjs")).toBe(true);

    const verified = runScript(["verify", "--manifest", manifestPath], testDir);
    expect(verified.exitCode, verified.stderr).toBe(0);

    // Corrupt the archived copy: verification must fail (checksum mismatch).
    appendFileSync(path.join(outDir, manifest.archives[0]!.file), "corruption");
    const corrupted = runScript(["verify", "--manifest", manifestPath], testDir);
    expect(corrupted.exitCode).not.toBe(0);
    expect(corrupted.stderr).toContain("FAIL");
  }, 30_000);
});
