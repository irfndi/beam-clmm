/* oxlint-disable */
import "./load-env.js";
import fs from "fs";
import path from "path";
import { Effect } from "effect";
import { program, buildLayer } from "./program.js";
import { ConfigService, ConfigLive } from "./config-service.js";
import { AdapterService } from "./services.js";
import { ACTIVE_CHAIN_ID, BEAM_CHAIN_NAME } from "./adapter-service.js";
import { createLogger } from "./logger.js";
import { errorReporter } from "./error-reporter.js";
import { getCurrentVersion } from "./version.js";
import {
  getBeamConfigDir,
  getBeamDataDir,
  getBeamDbPath,
  getBeamEnvPath,
  getBeamLogsDir,
} from "./paths.js";

function redirectStdoutStderrToFile(): void {
  const logsDir = getBeamLogsDir();
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  const logPath = path.join(logsDir, "engine.log");
  const stream = fs.createWriteStream(logPath, { flags: "a" });

  const originalStdoutWrite = process.stdout.write.bind(process.stdout) as (
    chunk: unknown,
    encoding?: unknown,
    cb?: unknown,
  ) => boolean;
  const originalStderrWrite = process.stderr.write.bind(process.stderr) as (
    chunk: unknown,
    encoding?: unknown,
    cb?: unknown,
  ) => boolean;
  const streamWrite = stream.write.bind(stream) as (
    chunk: unknown,
    encoding?: unknown,
    cb?: unknown,
  ) => boolean;

  let streamBroken = false;

  stream.on("error", (err) => {
    if (streamBroken) return;
    streamBroken = true;
    // Restore original writers so a broken stream doesn't keep swallowing output.
    process.stdout.write = originalStdoutWrite as typeof process.stdout.write;
    process.stderr.write = originalStderrWrite as typeof process.stderr.write;
    process.stderr.write(`[run-engine] log stream error: ${err.message}\n`);
  });

  function safeStreamWrite(chunk: unknown, encoding?: unknown, cb?: unknown): void {
    if (streamBroken) return;
    Effect.runSync(
      Effect.try({
        try: () => streamWrite(chunk, encoding, cb),
        catch: () => undefined,
      }),
    );
  }

  process.stdout.write = function (chunk: unknown, encoding?: unknown, cb?: unknown): boolean {
    safeStreamWrite(chunk, encoding, cb);
    return originalStdoutWrite(chunk, encoding, cb);
  } as typeof process.stdout.write;

  process.stderr.write = function (chunk: unknown, encoding?: unknown, cb?: unknown): boolean {
    safeStreamWrite(chunk, encoding, cb);
    return originalStderrWrite(chunk, encoding, cb);
  } as typeof process.stderr.write;
}

redirectStdoutStderrToFile();

function ensureError(cause: unknown): Error {
  if ((cause as object) instanceof Error) {
    return cause as Error;
  }
  return new Error(String(cause));
}

export function runEngine(): Promise<void> {
  errorReporter.setAppVersion(getCurrentVersion());

  const logger = createLogger("run-engine");
  logger.info(`Beam engine starting — version ${getCurrentVersion()}`);
  logger.info(
    `Resolved paths: installDir=${process.env.BEAM_INSTALL_DIR ?? "(not set)"} configDir=${getBeamConfigDir()} dataDir=${getBeamDataDir()} envPath=${getBeamEnvPath()} dbPath=${getBeamDbPath()} logsDir=${getBeamLogsDir()}`,
  );

  process.on("uncaughtException", (err) => {
    errorReporter.report(ensureError(err), { severity: "critical" });
    console.error("Uncaught exception:", err);
    setImmediate(() =>
      Effect.runFork(
        errorReporter.flushEffect(2_000).pipe(Effect.ensuring(Effect.sync(() => process.exit(1)))),
      ),
    );
  });

  const config = Effect.runSync(ConfigService.pipe(Effect.provide(ConfigLive)));

  // Chain-identity pre-flight (fail-closed): every contract address this
  // engine uses is the ACTIVE chain's (BEAM_CHAIN, default base). Verify the
  // CONFIGURED RPC reports the ACTIVE chain id before the program effect scans
  // or broadcasts anything — a wrong RPC URL would otherwise silently target
  // the wrong network. A transport error is tolerated (the first scan cycle
  // surfaces connectivity anyway); a WRONG chain is never tolerated. Runs on
  // the adapter's own client via the real layer, so paper and live mode share
  // the exact same check. Only the adapter subtree of the layer graph is
  // constructed here (adapter -> configLayer); the DB stays untouched.
  const chainPreflight = Effect.gen(function* () {
    const adapter = yield* AdapterService;
    const connectedChainId: number | null = yield* adapter.verifyChainId
      ? adapter.verifyChainId().pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((id) => id as number | null),
        )
      : Effect.succeed<number | null>(null);
    if (connectedChainId !== null && connectedChainId !== ACTIVE_CHAIN_ID) {
      return yield* Effect.fail(
        new Error(
          `Refusing to start: RPC reports chain ${connectedChainId}, expected ${ACTIVE_CHAIN_ID} ` +
            `(${BEAM_CHAIN_NAME}, active via BEAM_CHAIN). Fix RPC_URL / BEAM_CHAIN before running the engine.`,
        ),
      );
    }
    if (connectedChainId === ACTIVE_CHAIN_ID) {
      logger.info(`Chain verified: ${BEAM_CHAIN_NAME} (${ACTIVE_CHAIN_ID})`);
    } else {
      logger.info(
        "Chain verification skipped (RPC unreachable at boot); first scan cycle will surface connectivity",
      );
    }
  }).pipe(Effect.provide(buildLayer(config)));

  // Fatal path: report, drain pending reports (bounded), then let the
  // settlement below exit nonzero. Awaited inline (not setImmediate+exit) so
  // the graceful path's exit code can never race the fatal one.
  let fatalExitCode: number | null = null;
  const fatal = (err: unknown) =>
    Effect.gen(function* () {
      fatalExitCode = 1;
      errorReporter.report(ensureError(err), { severity: "critical" });
      console.error("Fatal error:", err);
      yield* errorReporter.flushEffect(2_000).pipe(Effect.timeout("3 seconds"), Effect.ignore);
    });

  // The program effect only settles when the scheduler stops: on SIGINT/
  // SIGTERM it drains (scope finalizers run: DB close, servers stop) and
  // returns normally; on a fatal defect the catch above reports it. Either
  // way the process must exit explicitly here — open handles (log stream)
  // would otherwise keep the loop alive after a clean drain.
  return Effect.runPromise(
    chainPreflight.pipe(
      Effect.catch(fatal),
      Effect.andThen(program.pipe(Effect.provide(buildLayer(config)), Effect.catch(fatal))),
    ),
  ).then(
    () => {
      process.exit(fatalExitCode ?? 0);
    },
    (err: unknown) => {
      errorReporter.report(ensureError(err), { severity: "critical" });
      console.error("Fatal error:", err);
      process.exit(1);
    },
  );
}
/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-unknown-parameters */
