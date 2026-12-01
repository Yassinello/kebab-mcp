import { NextResponse } from "next/server";
import { detectStorageMode, clearStorageModeCache } from "@/core/storage-mode";
import { getKVStore, getLocalFilesystemKV, kvScanAll, type KVStore } from "@/core/kv-store";
import {
  CRED_PREFIX,
  readAllCredentialsFromKV,
  resetCredentialHydration,
} from "@/core/credential-store";
import { getEnvStore } from "@/core/env-store";
import { isRuntimeSavableKey } from "@/core/credential-save";
import { withAdminAuth } from "@/core/with-admin-auth";
import type { PipelineContext } from "@/core/pipeline";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";
import { loadSecretBox } from "@/core/secret-box";

/**
 * All `cred:*` values of a KV, keyed by env-var name, decrypted with that
 * KV's own data key (S1). Values it cannot open are left out.
 */
async function readCredentials(kv: KVStore): Promise<Record<string, string>> {
  const credKeys = await kvScanAll(kv, `${CRED_PREFIX}*`);
  const credValues = kv.mget
    ? await kv.mget(credKeys)
    : await Promise.all(credKeys.map((k) => kv.get(k)));
  const box = await loadSecretBox(kv, null);
  const out: Record<string, string> = {};
  for (let i = 0; i < credKeys.length; i++) {
    const k = credKeys[i];
    if (!k) continue;
    const v = credValues[i];
    const plain = v ? box.open(k, v) : undefined;
    if (plain) out[k.slice(CRED_PREFIX.length)] = plain;
  }
  return out;
}

/**
 * POST /api/storage/migrate
 * Body: { direction: 'file-to-kv' | 'kv-to-file', dryRun?: boolean }
 *
 * Moves credential data between backends. The default direction is the
 * common upgrade path — a user runs Docker with file storage, decides they
 * want multi-instance / backup, configures Upstash, and clicks "Migrate".
 *
 * The reverse (kv-to-file) is rare but supported for the
 * "I want to leave Upstash" case. KV → File copies `cred:*` into the
 * filesystem KV (data/kv.json), never into `.env` (D-02), and only if the
 * FS is actually writable; otherwise we 422 with a helpful message.
 *
 * dryRun returns the diff (which keys would be added/updated/skipped)
 * without touching the destination — used by the UI preview step.
 *
 * Atomic per-key: a partial failure mid-loop returns the keys that did
 * succeed in `migrated` and the failures in `errors` so the operator can
 * retry just those.
 */
async function postHandler(ctx: PipelineContext) {
  const request = ctx.request;

  let body: { direction?: string; dryRun?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const direction = body.direction;
  const dryRun = Boolean(body.dryRun);

  if (direction !== "file-to-kv" && direction !== "kv-to-file") {
    return NextResponse.json(
      { ok: false, error: "direction must be 'file-to-kv' or 'kv-to-file'" },
      { status: 400 }
    );
  }

  const report = await detectStorageMode();

  if (direction === "file-to-kv") {
    if (report.mode !== "kv") {
      return NextResponse.json(
        {
          ok: false,
          error: `Cannot migrate to KV — current mode is '${report.mode}'. Configure UPSTASH_REDIS_REST_URL/TOKEN first.`,
          mode: report.mode,
        },
        { status: 422 }
      );
    }

    // Source: the legacy `.env` file, overlaid with the credentials saved
    // in the filesystem KV (where dashboard saves land without Upstash —
    // D-02). The filesystem KV wins: it holds the latest save.
    let sourceVars: Record<string, string>;
    try {
      const envFileVars = await getEnvStore().read();
      const fileKvCreds = await readCredentials(getLocalFilesystemKV()).catch(
        () => ({}) as Record<string, string>
      );
      sourceVars = { ...envFileVars, ...fileKvCreds };
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: `Failed to read source env store: ${toMsg(err)}`,
        },
        { status: 500 }
      );
    }

    // Existing KV creds — used to compute diff
    const existing = await readAllCredentialsFromKV();

    const toAdd: string[] = [];
    const toUpdate: string[] = [];
    const unchanged: string[] = [];

    for (const [k, v] of Object.entries(sourceVars)) {
      if (!v) continue;
      // Only migrate cred-like vars (caps + underscores). Skip Vercel meta,
      // Node runtime keys, etc. — same skip set as env-export.
      if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) continue;
      if (k.startsWith("VERCEL_") || k === "NODE_ENV" || k === "NEXT_RUNTIME") continue;
      // D-02: the instance's own keys and the KV location stay in the env.
      if (!isRuntimeSavableKey(k)) continue;

      if (!(k in existing)) toAdd.push(k);
      else if (existing[k] !== v) toUpdate.push(k);
      else unchanged.push(k);
    }

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        direction,
        sourceMode: "file",
        targetMode: report.mode,
        diff: { add: toAdd, update: toUpdate, unchanged },
      });
    }

    // Execute: write each add+update key individually so partial failures
    // surface per-key in the response (matches the docstring's "atomic
    // per-key" guarantee). We can't use saveCredentialsToKV's bulk
    // Promise.all because Promise.all rejects on first failure and we'd lose
    // visibility on which keys actually landed.
    const kv = getKVStore();
    // S1: sealed with the destination's data key (refused when locked).
    const box = await loadSecretBox(kv, null);
    const errors: { key: string; error: string }[] = [];
    let migrated = 0;
    for (const k of [...toAdd, ...toUpdate]) {
      try {
        const v = sourceVars[k];
        if (v === undefined) continue;
        await kv.set(`${CRED_PREFIX}${k}`, box.seal(`${CRED_PREFIX}${k}`, v));
        migrated++;
      } catch (err) {
        errors.push({
          key: k,
          error: toMsg(err),
        });
      }
    }

    // D-02: the migrated values reach the running instance through the KV
    // hydration, never through process.env.
    resetCredentialHydration();
    clearStorageModeCache();
    return NextResponse.json({
      ok: errors.length === 0,
      direction,
      migrated,
      diff: { add: toAdd, update: toUpdate, unchanged },
      errors,
    });
  }

  // kv-to-file
  // We need TWO separate guarantees that the unified mode value can't give us
  // alone: (a) the KV source is reachable, (b) the FS destination is writable.
  // detectStorageMode() only reports one, so we re-probe the FS independently
  // here. The most common scenario for this branch is "Docker user with both
  // Upstash AND a writable volume who wants to leave Upstash" — both are live
  // simultaneously.
  if (report.mode !== "kv") {
    return NextResponse.json(
      {
        ok: false,
        error: `Cannot migrate from KV — KV is not the active source (mode: '${report.mode}'). Upstash env vars must be set and reachable.`,
        mode: report.mode,
      },
      { status: 422 }
    );
  }
  // Independent FS probe for destination — bypass the mode cache since we
  // need a fresh boolean answer about the *file* path, not the unified mode.
  const { promises: fsp } = await import("node:fs");
  const { randomBytes } = await import("node:crypto");
  const path = await import("node:path");
  const kvPath = getConfig("KEBAB_KV_PATH");
  const dataDir = kvPath ? path.dirname(kvPath) : path.resolve(process.cwd(), "data");
  const probePath = path.join(dataDir, `.mymcp-probe-${randomBytes(4).toString("hex")}`);
  try {
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.writeFile(probePath, "probe", "utf-8");
    await fsp.unlink(probePath).catch(() => undefined);
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Destination filesystem is not writable: ${toMsg(err)}. Migration aborted to avoid data loss.`,
      },
      { status: 422 }
    );
  }

  const sourceVars = await readCredentials(getKVStore());

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      direction,
      sourceMode: "kv",
      targetMode: "file",
      diff: { add: Object.keys(sourceVars), update: [], unchanged: [] },
    });
  }

  // D-02: the destination is the filesystem KV (`cred:*` in data/kv.json),
  // the store a local / Docker instance reads its saved settings from once
  // Upstash is removed — never the `.env` file.
  const target = getLocalFilesystemKV();
  let written = 0;
  try {
    // S1: re-sealed with the file KV's own data key.
    const box = await loadSecretBox(target, null);
    for (const [k, v] of Object.entries(sourceVars)) {
      const key = `${CRED_PREFIX}${k}`;
      // The multi-account index holds no secret and stays readable.
      await target.set(key, /^acct:[^:]+:__index__$/.test(k) ? v : box.seal(key, v));
      written++;
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Write to the filesystem storage failed: ${toMsg(err)}`,
      },
      { status: 500 }
    );
  }

  clearStorageModeCache();
  return NextResponse.json({
    ok: true,
    direction,
    migrated: written,
    diff: { add: Object.keys(sourceVars), update: [], unchanged: [] },
    errors: [],
  });
}

export const POST = withAdminAuth(postHandler);
