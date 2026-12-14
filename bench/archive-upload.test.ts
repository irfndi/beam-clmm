import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  r2ConfigFromEnv,
  signR2Put,
  uploadArchiveDir,
  type R2Config,
} from "../scripts/archive-upload.js";

const config: R2Config = {
  accountId: "acct123",
  bucket: "beam-archives",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secretsecret",
};
const NOW = new Date("2026-12-14T10:00:00.000Z");

describe("r2ConfigFromEnv", () => {
  it("requires account, bucket, and keypair from the environment", () => {
    expect(() => r2ConfigFromEnv({})).toThrow("R2_ACCOUNT_ID");
    expect(
      r2ConfigFromEnv({
        R2_ACCOUNT_ID: "a",
        R2_BUCKET: "b",
        R2_ACCESS_KEY_ID: "k",
        R2_SECRET_ACCESS_KEY: "s",
      }),
    ).toEqual({
      accountId: "a",
      bucket: "b",
      accessKeyId: "k",
      secretAccessKey: "s",
    });
    // AWS_* fallbacks for the keypair.
    expect(
      r2ConfigFromEnv({
        R2_ACCOUNT_ID: "a",
        R2_BUCKET: "b",
        AWS_ACCESS_KEY_ID: "k2",
        AWS_SECRET_ACCESS_KEY: "s2",
      }).accessKeyId,
    ).toBe("k2");
  });
});

describe("signR2Put", () => {
  it("produces a deterministic SigV4 PUT with the sha256 metadata header", () => {
    const body = Buffer.from("hello archive");
    const sha = createHash("sha256").update(body).digest("hex");
    const a = signR2Put({
      config,
      key: "state/base.db",
      body,
      contentType: "application/octet-stream",
      sha256Hex: sha,
      now: NOW,
    });
    const b = signR2Put({
      config,
      key: "state/base.db",
      body,
      contentType: "application/octet-stream",
      sha256Hex: sha,
      now: NOW,
    });
    expect(a).toEqual(b);
    expect(a.url).toBe("https://acct123.r2.cloudflarestorage.com/beam-archives/state/base.db");
    expect(a.headers["x-amz-meta-sha256"]).toBe(sha);
    expect(a.headers["x-amz-date"]).toBe("20261214T100000Z");
    expect(a.headers.authorization).toContain(
      "Credential=AKIDEXAMPLE/20261214/auto/s3/aws4_request",
    );
    expect(a.headers.authorization).toContain("Signature=");
    // Secret never appears in URL or headers.
    expect(a.url).not.toContain("secretsecret");
    expect(JSON.stringify(a.headers)).not.toContain("secretsecret");
  });

  it("URL-encodes object keys segment-wise", () => {
    const signed = signR2Put({
      config,
      key: "state/a b.db",
      body: Buffer.from("x"),
      contentType: "application/octet-stream",
      sha256Hex: "00",
      now: NOW,
    });
    expect(signed.url).toContain("/state/a%20b.db");
  });
});

describe("uploadArchiveDir", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "beam-r2-"));
    fs.writeFileSync(path.join(dir, "base.db"), "db-bytes");
    fs.writeFileSync(path.join(dir, "manifest.json"), "{}");
    fs.mkdirSync(path.join(dir, "nested")); // directories are skipped
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("PUTs every flat file under the prefix and fails loudly on HTTP errors", async () => {
    const seen: string[] = [];
    const uploaded = await uploadArchiveDir({
      dir,
      config,
      prefix: "state/",
      now: NOW,
      fetchImpl: async (input) => {
        seen.push(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
        return new Response(null, { status: 200 });
      },
    });
    expect(uploaded.map((u) => u.key)).toEqual(["state/base.db", "state/manifest.json"]);
    expect(seen).toHaveLength(2);

    await expect(
      uploadArchiveDir({
        dir,
        config,
        now: NOW,
        fetchImpl: async () => new Response("no", { status: 403 }),
      }),
    ).rejects.toThrow("HTTP 403");
  });
});
