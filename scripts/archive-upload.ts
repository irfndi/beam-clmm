#!/usr/bin/env bun
// Upload a state archive directory (from scripts/archive-state.ts export)
// to Cloudflare R2 — an S3-compatible object store — using a minimal
// SigV4-signed PUT per file. No SDK dependency: one fetch per file.
//
//   export R2_ACCOUNT_ID=... R2_BUCKET=beam-archives \
//     R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=...
//   bun scripts/archive-upload.ts --dir .data/archives/2026-12-13 [--prefix state/]
//
// Credentials come from the environment only (host .env); nothing secret
// is committed. Each object also gets a `sha256` metadata header so the
// remote copy can be verified without downloading it first.
import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface R2Config {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function r2ConfigFromEnv(env: Record<string, string | undefined>): R2Config {
  const accountId = env.R2_ACCOUNT_ID ?? "";
  const bucket = env.R2_BUCKET ?? "";
  const accessKeyId = env.R2_ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID ?? "";
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY ?? "";
  const missing = [
    accountId === "" && "R2_ACCOUNT_ID",
    bucket === "" && "R2_BUCKET",
    accessKeyId === "" && "R2_ACCESS_KEY_ID",
    secretAccessKey === "" && "R2_SECRET_ACCESS_KEY",
  ].filter((v): v is string => v !== false);
  if (missing.length > 0) {
    throw new Error(`missing required env: ${missing.join(", ")}`);
  }
  return { accountId, bucket, accessKeyId, secretAccessKey };
}

function hmacHex(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

export interface SignedPut {
  readonly url: string;
  readonly headers: Record<string, string>;
}

/** SigV4-sign a single-object PUT for R2 (region "auto", service "s3"). */
export function signR2Put(args: {
  readonly config: R2Config;
  readonly key: string;
  readonly body: Buffer;
  readonly contentType: string;
  readonly sha256Hex: string;
  readonly now: Date;
}): SignedPut {
  const { config } = args;
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${config.bucket}/${args.key.split("/").map(encodeURIComponent).join("/")}`;
  const url = `https://${host}${canonicalUri}`;
  const amzDate = args.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = createHash("sha256").update(args.body).digest("hex");
  const headers = {
    "content-length": String(args.body.length),
    "content-type": args.contentType,
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    "x-amz-meta-sha256": args.sha256Hex,
  };
  // SAFETY: Object.keys of the literal above is exactly its key set.
  const signedHeaderNames = (Object.keys(headers) as Array<keyof typeof headers>).sort();
  const canonicalHeaders = signedHeaderNames.map((n) => `${n}:${headers[n]}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const kDate = hmacHex(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacHex(kDate, "auto");
  const kService = hmacHex(kRegion, "s3");
  const kSigning = hmacHex(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return {
    url,
    headers: {
      ...headers,
      authorization:
        `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

/** Upload every file in `dir` (flat archive layout) under `prefix`. */
export async function uploadArchiveDir(args: {
  readonly dir: string;
  readonly config: R2Config;
  readonly prefix?: string;
  readonly fetchImpl?: FetchLike;
  readonly now?: Date;
}): Promise<
  ReadonlyArray<{ readonly file: string; readonly key: string; readonly sizeBytes: number }>
> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const prefix = (args.prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  const names = fs
    .readdirSync(args.dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort();
  const uploaded: Array<{ file: string; key: string; sizeBytes: number }> = [];
  for (const name of names) {
    const body = fs.readFileSync(path.join(args.dir, name));
    const key = prefix === "" ? name : `${prefix}/${name}`;
    const signed = signR2Put({
      config: args.config,
      key,
      body,
      contentType: name.endsWith(".json") ? "application/json" : "application/octet-stream",
      sha256Hex: createHash("sha256").update(body).digest("hex"),
      now: args.now ?? new Date(),
    });
    const res = await fetchImpl(signed.url, {
      method: "PUT",
      headers: signed.headers,
      body,
    });
    if (!res.ok) {
      throw new Error(`R2 PUT failed for ${name}: HTTP ${res.status}`);
    }
    uploaded.push({ file: name, key, sizeBytes: body.length });
  }
  return uploaded;
}

function parseArgs(argv: ReadonlyArray<string>) {
  let dir: string | null = null;
  let prefix = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dir") dir = argv[++i] ?? null;
    else if (arg.startsWith("--dir=")) dir = arg.slice("--dir=".length);
    else if (arg === "--prefix") prefix = argv[++i] ?? "";
    else if (arg.startsWith("--prefix=")) prefix = arg.slice("--prefix=".length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { dir: dir ?? path.join(repoRoot, ".data", "archives"), prefix };
}

if (import.meta.main) {
  try {
    const { dir, prefix } = parseArgs(process.argv.slice(2));
    const config = r2ConfigFromEnv(process.env);
    const uploaded = await uploadArchiveDir({ dir, config, prefix });
    for (const u of uploaded) {
      console.info(`uploaded ${u.file} -> ${u.key} (${u.sizeBytes} bytes)`);
    }
    console.info(`done: ${uploaded.length} object(s) in bucket ${config.bucket}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
