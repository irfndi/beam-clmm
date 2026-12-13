import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase } from "../engine/db.js";

// SAFETY: COUNT(*) always returns one numeric `count` column.
type CountRow = { readonly count: number };

function indexNames(db: Database): ReadonlySet<string> {
  // SAFETY: sqlite_master `name` is TEXT for every index row.
  const rows = db
    .query("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all() as Array<{ readonly name: string }>;
  return new Set(rows.map((r) => r.name));
}

describe("migration v29 audit/snapshot indexes", () => {
  let testDirectory: string | null = null;

  afterEach(() => {
    if (testDirectory !== null) {
      rmSync(testDirectory, { recursive: true, force: true });
      testDirectory = null;
    }
  });

  it("adds idx_audit_timestamp, drops the duplicate snapshot index, keeps the unique one", () => {
    testDirectory = mkdtempSync(join(tmpdir(), "beam-db-index-v28-upgrade-"));
    const dbPath = join(testDirectory, "beam.db");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE _migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
      INSERT INTO _migrations (version, name, applied_at)
      VALUES (28, 'decision_journal', 1);

      CREATE TABLE audit (
        id TEXT PRIMARY KEY,
        timestamp INTEGER
      );
      CREATE TABLE pool_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pool_address TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX idx_snapshots_pool_time
        ON pool_snapshots(pool_address, timestamp);
      CREATE UNIQUE INDEX uniq_snapshots_pool_time
        ON pool_snapshots(pool_address, timestamp);
    `);
    legacy.close();

    const upgraded = createDatabase(dbPath);
    const indexes = indexNames(upgraded);
    expect(indexes.has("idx_audit_timestamp")).toBe(true);
    expect(indexes.has("idx_snapshots_pool_time")).toBe(false);
    expect(indexes.has("uniq_snapshots_pool_time")).toBe(true);
    // SAFETY: COUNT(*) always returns one numeric `count` column.
    const migrationCount = upgraded
      .query("SELECT COUNT(*) AS count FROM _migrations WHERE version = 29")
      .get() as CountRow;
    expect(migrationCount.count).toBe(1);
    upgraded.close();

    // Idempotent reopen: v29 does not re-run, indexes stay as migrated.
    const reopened = createDatabase(dbPath);
    const reopenedIndexes = indexNames(reopened);
    expect(reopenedIndexes.has("idx_audit_timestamp")).toBe(true);
    expect(reopenedIndexes.has("idx_snapshots_pool_time")).toBe(false);
    reopened.close();
  });
});
