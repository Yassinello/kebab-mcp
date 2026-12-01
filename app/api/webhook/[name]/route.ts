import { createHmac, createHash, timingSafeEqual } from "crypto";
import { getContextKVStore } from "@/core/request-context";
import {
  composeRequestPipeline,
  rehydrateStep,
  rateLimitStep,
  bodyParseStep,
  hydrateCredentialsStep,
  type PipelineContext,
} from "@/core/pipeline";
import { getConfig, getConfigInt } from "@/core/config-facade";

/** Maximum webhook payload size: 1 MB. */
const MAX_PAYLOAD_BYTES = 1_048_576;

/**
 * Low (2026-11 audit) — replay protection of signed deliveries:
 *   - with `X-Webhook-Timestamp` (Unix seconds), the signature covers
 *     `<timestamp>.<raw body>` and the timestamp must be within
 *     REPLAY_WINDOW_SECONDS of now;
 *   - every signed delivery is accepted once: the same signature seen again
 *     (within the window, or 24 h for a delivery without timestamp) is
 *     acknowledged without being stored again.
 * `KEBAB_WEBHOOK_REQUIRE_TIMESTAMP=1` refuses deliveries without timestamp.
 */
const REPLAY_WINDOW_SECONDS = 300;
const UNTIMED_REPLAY_TTL_SECONDS = 24 * 60 * 60;

/**
 * Webhook receiver endpoint.
 *
 * POST /api/webhook/:name
 *
 * Validates `name` against MYMCP_WEBHOOKS allowlist (comma-separated).
 * Optional HMAC-SHA256 signature verification via MYMCP_WEBHOOK_SECRET_<NAME>.
 * Stores payload in KV at `webhook:last:<name>`.
 *
 * v0.11 Phase 41: pipeline provides rehydrate + IP-keyed rate-limit +
 * body-parse. HMAC signature check stays inline (route-specific). The
 * legacy `BOOTSTRAP_EXEMPT:` marker was removed — rehydrate now runs
 * via the pipeline's `rehydrateStep`.
 *
 * PIPE-04 rate-limit scope: 30/min/IP (opt-in via MYMCP_RATE_LIMIT_ENABLED).
 * Anonymous caller surface — IP is the right key.
 */

function getAllowedWebhooks(): Set<string> {
  const raw = getConfig("KEBAB_WEBHOOKS")?.trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Resolve the HMAC secret for a webhook. `KEBAB_WEBHOOK_SECRET_<NAME>` is
 * the canonical name; the legacy `MYMCP_WEBHOOK_SECRET_<NAME>` still works.
 * Secrets saved from the dashboard live in KV (`cred:*`) and are visible
 * here because the pipeline runs `hydrateCredentialsStep` (SEC-11).
 */
function getWebhookSecret(name: string): string | undefined {
  const suffix = name.toUpperCase().replace(/-/g, "_");
  return getConfig(`KEBAB_WEBHOOK_SECRET_${suffix}`) || getConfig(`MYMCP_WEBHOOK_SECRET_${suffix}`);
}

function requireTimestamp(): boolean {
  const v = getConfig("KEBAB_WEBHOOK_REQUIRE_TIMESTAMP");
  return v === "1" || v === "true";
}

function allowUnsigned(): boolean {
  const v = getConfig("KEBAB_WEBHOOK_ALLOW_UNSIGNED");
  return v === "1" || v === "true";
}

function verifySignature(body: string, name: string, signature: string): boolean {
  const secret = getWebhookSecret(name);
  if (!secret) return false;

  const expected = createHmac("sha256", secret).update(body).digest("hex");
  // Hash both sides to fixed length before comparing — prevents timing leak
  // on length mismatch (timingSafeEqual throws on different-length buffers).
  const expectedHash = createHash("sha256").update(expected).digest();
  const providedHash = createHash("sha256").update(signature).digest();
  return timingSafeEqual(expectedHash, providedHash);
}

async function webhookHandler(ctx: PipelineContext): Promise<Response> {
  const request = ctx.request;
  const routeCtx = ctx.routeParams as { params: Promise<{ name: string }> };
  const { name } = await routeCtx.params;
  const normalizedName = name.trim().toLowerCase();

  // Validate against allowlist
  const allowed = getAllowedWebhooks();
  if (!allowed.has(normalizedName)) {
    return new Response(JSON.stringify({ error: "Webhook not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  // bodyParseStep already buffered the body, honored Content-Length + stream
  // size limits, and parsed JSON best-effort. `ctx.parsedBody` is either a
  // parsed object or the raw string (the webhook-fallback shape).
  const parsed = ctx.parsedBody;
  const body: string = typeof parsed === "string" ? parsed : JSON.stringify(parsed ?? "");

  // HMAC must verify over the EXACT raw bytes (ctx.rawBody), not a
  // re-serialized parse — JSON.stringify(parsed) won't byte-reproduce the
  // sender's payload, so a valid signature over a JSON body would be
  // rejected. Fall back to `body` only if rawBody is somehow absent.
  const rawBody: string = typeof ctx.rawBody === "string" ? ctx.rawBody : body;

  // HMAC signature verification. SEC-11 (2026-11 audit): fail closed — an
  // allowlisted webhook without a secret used to accept anyone's payload,
  // which the LLM then reads back through the webhook tools (prompt
  // injection channel). KEBAB_WEBHOOK_ALLOW_UNSIGNED=1 restores the old
  // behaviour for operators who accept that risk.
  if (!getWebhookSecret(normalizedName)) {
    if (!allowUnsigned()) {
      return new Response(
        JSON.stringify({
          error: "Webhook secret not configured",
          hint: `Set KEBAB_WEBHOOK_SECRET_${normalizedName.toUpperCase().replace(/-/g, "_")} (or KEBAB_WEBHOOK_ALLOW_UNSIGNED=1 to accept unsigned payloads).`,
        }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
  } else {
    const signature = request.headers.get("x-webhook-signature");
    const tsHeader = request.headers.get("x-webhook-timestamp");
    const unauthorized = (error: string) =>
      new Response(JSON.stringify({ error }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    let signed = rawBody;
    if (tsHeader !== null) {
      const ts = /^\d{1,12}$/.test(tsHeader.trim()) ? Number(tsHeader.trim()) : NaN;
      if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > REPLAY_WINDOW_SECONDS) {
        return unauthorized("Stale or invalid timestamp");
      }
      signed = `${ts}.${rawBody}`;
    } else if (requireTimestamp()) {
      return unauthorized("Timestamp required");
    }
    if (!signature || !verifySignature(signed, normalizedName, signature)) {
      return unauthorized("Invalid signature");
    }
    // Replay: a signature is accepted once.
    const kvSeen = getContextKVStore();
    if (typeof kvSeen.setIfNotExists === "function") {
      const seenKey = `webhook:seen:${normalizedName}:${createHash("sha256").update(signature).digest("hex").slice(0, 32)}`;
      const first = await kvSeen.setIfNotExists(seenKey, "1", {
        ttlSeconds: tsHeader !== null ? REPLAY_WINDOW_SECONDS * 2 : UNTIMED_REPLAY_TTL_SECONDS,
      });
      if (!first.ok) {
        return new Response(JSON.stringify({ ok: true, duplicate: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
  }

  // Use the parsed object when JSON parse succeeded; fall back to the raw
  // string for non-JSON payloads (form-encoded, raw text).
  const payload = typeof parsed === "object" && parsed !== null ? parsed : body;

  const contentType = request.headers.get("content-type") || "application/octet-stream";
  const receivedAt = new Date().toISOString();
  const entry = {
    payload,
    receivedAt,
    contentType,
  };

  // Store in KV — both `last` pointer and history ring buffer.
  // SEC-01b: getContextKVStore() scopes writes to the current tenant
  // (null = untenanted, same as before for default-tenant callers).
  // Webhook endpoints currently don't parse a tenant header; the
  // multi-tenant webhook routing story is v0.11 work. For now, all
  // webhook writes land under the null-tenant namespace, but the
  // getContextKVStore() wiring is in place so a future tenant-aware
  // middleware just works.
  const kv = getContextKVStore();
  const entryJson = JSON.stringify(entry);
  await kv.set(`webhook:last:${normalizedName}`, entryJson);

  // History: store timestamped entry + prune beyond limit
  const historyLimit = Math.max(1, getConfigInt("KEBAB_WEBHOOK_HISTORY_SIZE", 10));
  const ts = Date.now();
  await kv.set(`webhook:history:${normalizedName}:${ts}`, entryJson);

  // Prune: list all history keys for this webhook and remove oldest beyond limit
  const historyPrefix = `webhook:history:${normalizedName}:`;
  const historyKeys = await kv.list(historyPrefix);
  if (historyKeys.length > historyLimit) {
    // Sort by timestamp (ascending) and delete the oldest
    const sorted = historyKeys
      .map((k) => ({ key: k, ts: parseInt(k.slice(historyPrefix.length), 10) }))
      .sort((a, b) => a.ts - b.ts);
    const toDelete = sorted.slice(0, sorted.length - historyLimit);
    await Promise.all(toDelete.map(({ key }) => kv.delete(key)));
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export const POST = composeRequestPipeline(
  [
    rehydrateStep,
    rateLimitStep({ scope: "webhook", keyFrom: "ip", limit: 30 }),
    bodyParseStep({ maxBytes: MAX_PAYLOAD_BYTES }),
    // SEC-11: dashboard-saved secrets / KEBAB_WEBHOOKS live in KV.
    hydrateCredentialsStep,
  ],
  webhookHandler
);
