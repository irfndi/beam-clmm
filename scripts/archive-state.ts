#!/usr/bin/env bun
// State archive/restore tooling (issue #23): consistent SQLite snapshots
// via VACUUM INTO (safe against a live WAL database), a SHA-256 manifest
// with integrity + baseline row counts, and a verify command that
// re-checks every archived file against the manifest before restore.
//
//   bun scripts/archive-state.ts export --out .data/archives/2026-12-13 \
//     .data/multichain/base.db .data/multichain/base-live.db
//   bun scripts/archive-state.ts verify --manifest <dir>/manifest.json
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Tables whose baseline row counts are pinned in the manifest. */
const COUNTED_TABLES = [
  "positions",
  "settlement_jobs",
  "execution_operations",
  "pool_snapshots",
  "decision_journal",
  "signal_snapshots",
  "audit",
  "token_candidates",
  "wallet_safety_pauses",
] as const;

export interface ArchiveEntry {
  readonly source: string;
  readonly file: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly integrity: string;
  readonly tables: Readonly<Record<string, number>>;
}

export interface ArchiveFileEntry {
  readonly source: string;
  readonly file: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ArchiveManifest {
  readonly createdAt: string;
  readonly archives: ReadonlyArray<ArchiveEntry>;
  readonly files: ReadonlyArray<ArchiveFileEntry>;
}

function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function tableCounts(db: Database): Map<string, number> {
  const counts = new Map<string, number>();
  for (const table of COUNTED_TABLES) {
    const exists = db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (exists === null) continue;
    // SAFETY: table is from the fixed COUNTED_TABLES allowlist, never user input.
    const row = db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { readonly n: number };
    counts.set(table, Number(row.n));
  }
  return counts;
}

function integrityOf(dbPath: string): string {
  const db = new Database(dbPath, { readonly: true });
  try {
    // SAFETY: PRAGMA integrity_check always returns one text column.
    const row = db.query("PRAGMA integrity_check").get() as { readonly integrity_check: string } | null;
    return row?.integrity_check ?? "missing";
  } finally {
    db.close();
  }
}

function archiveOneDb(sourceDb: string, outDir: string, usedNames: Set<string>): ArchiveEntry {
  const base = path.basename(sourceDb);
  let fileName = base;
  if (usedNames.has(fileName)) {
    fileName = `${path.basename(path.dirname(sourceDb))}-${base}`;
  }
  usedNames.add(fileName);
  const dest = path.join(outDir, fileName);
  const source = new Database(sourceDb);
  try {
    // VACUUM INTO gives a transactionally consistent snapshot of the live
    // WAL database. Destination must not exist; quotes escaped by doubling.
    // SAFETY: dest is constructed here from caller-supplied outDir + basename.
    source.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
  } finally {
    source.close();
  }
  const integrity = integrityOf(dest);
  if (integrity !== "ok") {
    throw new Error(`integrity_check failed for archive of ${sourceDb}: ${integrity}`);
  }
  const db = new Database(dest, { readonly: true });
  let tables: Record<string, number>;
  try {
    tables = Object.fromEntries(tableCounts(db));
  } finally {
    db.close();
  }
  return {
    source: sourceDb,
    file: fileName,
    sha256: sha256File(dest),
    sizeBytes: fs.statSync(dest).size,
    integrity,
    tables,
  };
}

function exportArchives(outDir: string, dbPaths: ReadonlyArray<string>): ArchiveManifest {
  fs.mkdirSync(outDir, { recursive: true });
  const usedNames = new Set<string>();
  const archives = dbPaths.map((dbPath) => archiveOneDb(dbPath, outDir, usedNames));

  const files: ArchiveFileEntry[] = [];
  const pm2Config = path.join(repoRoot, "pm2.ecosystem.config.cjs");
  if (fs.existsSync(pm2Config)) {
    const dest = path.join(outDir, "pm2.ecosystem.config.cjs");
    fs.copyFileSync(pm2Config, dest);
    files.push({
      source: pm2Config,
      file: "pm2.ecosystem.config.cjs",
      sha256: sha256File(dest),
      sizeBytes: fs.statSync(dest).size,
    });
  }

  const manifest: ArchiveManifest = {
    createdAt: new Date().toISOString(),
    archives,
    files,
  };
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

export function verifyArchives(manifestPath: string): string[] {
  const failures: string[] = [];
  // SAFETY: manifest.json is produced by exportArchives above in this same
  // tool; verify re-checks every field against the files on disk before use.
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ArchiveManifest;
  const dir = path.dirname(manifestPath);
  for (const entry of manifest.archives) {
    const file = path.join(dir, entry.file);
    if (!fs.existsSync(file)) {
      failures.push(`${entry.file}: missing`);
      continue;
    }
    if (fs.statSync(file).size !== entry.sizeBytes) {
      failures.push(`${entry.file}: size mismatch`);
    }
    if (sha256File(file) !== entry.sha256) {
      failures.push(`${entry.file}: sha256 mismatch`);
    }
    const integrity = integrityOf(file);
    if (integrity !== "ok") {
      failures.push(`${entry.file}: integrity_check = ${integrity}`);
      continue;
    }
    const db = new Database(file, { readonly: true });
    let counts: Map<string, number>;
    try {
      counts = tableCounts(db);
    } finally {
      db.close();
    }
    for (const [table, expected] of Object.entries(entry.tables)) {
      if (counts.get(table) !== expected) {
        failures.push(`${entry.file}: table ${table} count ${counts.get(table) ?? "missing"} != ${expected}`);
      }
    }
  }
  for (const entry of manifest.files) {
    const file = path.join(dir, entry.file);
    if (!fs.existsSync(file)) {
      failures.push(`${entry.file}: missing`);
      continue;
    }
    if (sha256File(file) !== entry.sha256) {
      failures.push(`${entry.file}: sha256 mismatch`);
    }
  }
  return failures;
}

function parseArgs(argv: ReadonlyArray<string>) {
  let outDir: string | null = null;
  let manifest: string | null = null;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out") {
      outDir = argv[++i] ?? null;
    } else if (arg === "--manifest") {
      manifest = argv[++i] ?? null;
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
    } else if (arg.startsWith("--manifest=")) {
      manifest = arg.slice("--manifest=".length);
    } else {
      positional.push(arg);
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return {
    outDir: outDir ?? path.join(repoRoot, ".data", "archives", stamp),
    manifest: manifest ?? path.join(repoRoot, ".data", "archives", stamp, "manifest.json"),
    positional,
  };
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === "export") {
    if (args.positional.length === 0) {
      console.error("export requires at least one database path");
      process.exit(2);
    }
    const manifest = exportArchives(args.outDir, args.positional);
    for (const entry of manifest.archives) {
      console.info(
        `archived ${entry.source} -> ${entry.file} sha256=${entry.sha256.slice(0, 12)} size=${entry.sizeBytes} integrity=${entry.integrity}`,
      );
    }
    console.info(`manifest: ${path.join(args.outDir, "manifest.json")}`);
  } else if (command === "verify") {
    const failures = verifyArchives(args.manifest);
    if (failures.length > 0) {
      for (const failure of failures) console.error(`FAIL ${failure}`);
      process.exit(1);
    }
    console.info(`archive verified ok: ${args.manifest}`);
  } else {
    console.error("usage: archive-state.ts export [--out DIR] <db...> | verify --manifest <path>");
    process.exit(2);
  }
}
