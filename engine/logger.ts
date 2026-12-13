/* eslint-disable anti-slop/no-unknown-parameters */
import fs from "fs";
import path from "path";
import { getBeamLogsPath } from "./paths.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  component: string;
  msg: string;
  data?: unknown;
}

const AUDIT_PATH = process.env.BEAM_LOG_PATH ?? getBeamLogsPath();
let auditStream: fs.WriteStream | null = null;

// Size-based rotation for the audit trail (it previously grew unbounded:
// ~1.2MB/day → ~445MB/yr on the live host). At BEAM_LOG_MAX_BYTES
// (default 10MB) the file is renamed to .1 (older generations shift to
// .2/.3, the oldest is dropped) and a fresh file opened. Lines emitted
// while a rotation is in flight are buffered and flushed after reopen.
const LOG_MAX_BYTES = ((): number => {
  const parsed = Number(process.env.BEAM_LOG_MAX_BYTES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10 * 1024 * 1024;
})();
const LOG_KEEP_GENERATIONS = 3;
let auditBytesWritten = 0;
let rotating = false;
const pendingLines: string[] = [];

function getAuditStream(): fs.WriteStream {
  if (!auditStream) {
    fs.mkdirSync(path.dirname(AUDIT_PATH), { recursive: true, mode: 0o700 });
    auditStream = fs.createWriteStream(AUDIT_PATH, { flags: "a" });
    try {
      auditBytesWritten = fs.statSync(AUDIT_PATH).size;
    } catch {
      auditBytesWritten = 0;
    }
  }
  return auditStream;
}

function rotateAuditLog(firstLine: string): void {
  rotating = true;
  pendingLines.push(firstLine);
  const reopen = (): void => {
    try {
      for (let gen = LOG_KEEP_GENERATIONS - 1; gen >= 1; gen--) {
        const from = `${AUDIT_PATH}.${gen}`;
        if (fs.existsSync(from)) fs.renameSync(from, `${AUDIT_PATH}.${gen + 1}`);
      }
      if (fs.existsSync(AUDIT_PATH)) fs.renameSync(AUDIT_PATH, `${AUDIT_PATH}.1`);
    } catch {
      // Rotation is best-effort: if renaming fails, keep appending to the
      // current file rather than losing log lines.
    }
    auditStream = null;
    auditBytesWritten = 0;
    rotating = false;
    const buffered = pendingLines.splice(0, pendingLines.length);
    for (const line of buffered) writeAuditLine(line);
  };
  if (auditStream) {
    auditStream.end(reopen);
  } else {
    reopen();
  }
}

function writeAuditLine(line: string): void {
  if (rotating) {
    pendingLines.push(line);
    return;
  }
  auditBytesWritten += Buffer.byteLength(line);
  if (auditBytesWritten > LOG_MAX_BYTES) {
    rotateAuditLog(line);
    return;
  }
  getAuditStream().write(line);
}

const LEVEL_COLOR = {
  debug: "\x1b[90m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
} satisfies Record<LogLevel, string>;
const RESET = "\x1b[0m";

function emit(level: LogLevel, component: string, msg: string, data?: unknown) {
  const entry: LogEntry =
    data !== undefined
      ? { ts: new Date().toISOString(), level, component, msg, data }
      : { ts: new Date().toISOString(), level, component, msg };

  const color = LEVEL_COLOR[level];
  const tag = `${color}[${level.toUpperCase().padEnd(5)}]${RESET}`;
  const comp = `\x1b[35m[${component}]${RESET}`;
  const line = `${entry.ts} ${tag} ${comp} ${msg}`;
  if (level === "error") {
    console.error(line, data ?? "");
  } else if (level === "warn") {
    console.warn(line, data ?? "");
  } else {
    console.log(line, data ?? "");
  }

  writeAuditLine(JSON.stringify(entry) + "\n");
}

export function createLogger(component: string) {
  return {
    debug: (msg: string, data?: unknown) => emit("debug", component, msg, data),
    info: (msg: string, data?: unknown) => emit("info", component, msg, data),
    warn: (msg: string, data?: unknown) => emit("warn", component, msg, data),
    error: (msg: string, data?: unknown) => emit("error", component, msg, data),
  };
}
