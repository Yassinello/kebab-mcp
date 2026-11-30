import type { ApiConnection, ApiTool } from "../store";
import { safeFetch } from "@/core/safe-fetch";
import { isPublicUrl } from "@/core/url-safety";
import { toolUrlSafety } from "@/core/instance-origins";
import { getConfig } from "@/core/config-facade";
import { toMsg } from "@/core/error-utils";

/**
 * Runtime invocation for custom API tools.
 *
 * Flow:
 * 1. Resolve pathTemplate / queryTemplate / bodyTemplate using {{arg}} syntax.
 * 2. Concatenate connection.baseUrl + resolvedPath.
 * 3. SSRF-check the final URL (isPublicUrl). Override via
 *    KEBAB_API_CONN_ALLOW_LOCAL=1 for local dev.
 * 4. Merge connection.headers + auth headers.
 * 5. fetchWithTimeout(url, init, tool.timeoutMs).
 * 6. Return a text-safe body summary (no binary leak).
 */

const MAX_RESPONSE_BYTES = 512 * 1024;

function interpolate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_m, name) => {
    if (Object.prototype.hasOwnProperty.call(args, name)) {
      const v = args[name];
      return v === null || v === undefined ? "" : String(v);
    }
    return "";
  });
}

/**
 * SEC-09 (2026-11 audit): path interpolation. Values are percent-encoded
 * (`/` kept so multi-segment parameters keep working) and dot segments are
 * refused, so an argument such as `../admin/users?x=` can no longer walk
 * the connection's credentials to other endpoints of the same host.
 */
function interpolatePath(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_m, name) => {
    if (!Object.prototype.hasOwnProperty.call(args, name)) return "";
    const v = args[name];
    if (v === null || v === undefined) return "";
    const raw = String(v);
    if (raw.split("/").some((seg) => seg === "." || seg === "..")) {
      throw new Error(`Invalid path argument "${name}": dot segments are not allowed`);
    }
    return raw
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
  });
}

const JSON_SCALAR_RE = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)$/;

/**
 * SEC-09: JSON-aware body interpolation. Inside a JSON string literal
 * (`"{{x}}"`) the value is JSON-escaped; in a bare position (`{{n}}`) it is
 * inserted raw only when it is a JSON scalar (number / boolean / null) and
 * quoted as a JSON string otherwise. A value like `x","role":"admin` can no
 * longer inject keys.
 */
function interpolateJsonBody(template: string, args: Record<string, unknown>): string {
  const PLACEHOLDER = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/y;
  let out = "";
  let inString = false;
  let i = 0;
  while (i < template.length) {
    PLACEHOLDER.lastIndex = i;
    const m = PLACEHOLDER.exec(template);
    if (m) {
      out += renderJsonPlaceholder(args, m[1] as string, inString);
      i += m[0].length;
      continue;
    }
    const ch = template[i] as string;
    // Track whether we are inside a JSON string literal (quotes + escapes),
    // so "Hello {{name}}!" is recognised as a string context.
    if (inString && ch === "\\") {
      out += ch + (template[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === '"') inString = !inString;
    out += ch;
    i++;
  }
  return out;
}

function renderJsonPlaceholder(
  args: Record<string, unknown>,
  name: string,
  inString: boolean
): string {
  const has = Object.prototype.hasOwnProperty.call(args, name);
  const v = has ? args[name] : undefined;
  const str = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  // Inside a string literal: JSON-escape (quotes, backslashes, control chars).
  if (inString) return JSON.stringify(str).slice(1, -1);
  // Bare position: exactly ONE JSON value, never raw text.
  if (v === undefined || v === null) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") return JSON.stringify(v);
  const trimmed = str.trim();
  if (JSON_SCALAR_RE.test(trimmed)) return trimmed;
  // A string that is itself a JSON object/array (pre-audit behaviour) is
  // re-serialized — still a single value, so it cannot add sibling keys.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(trimmed));
    } catch {
      // not JSON — quote it below
    }
  }
  return JSON.stringify(str);
}

function looksLikeJson(template: string): boolean {
  const t = template.trim();
  return t.startsWith("{") || t.startsWith("[");
}

function interpolateQuery(
  template: Record<string, string>,
  args: Record<string, unknown>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(template)) {
    const rendered = interpolate(v, args);
    if (rendered !== "") out[k] = rendered;
  }
  return out;
}

function authHeaders(auth: ApiConnection["auth"]): Record<string, string> {
  switch (auth.type) {
    case "none":
      return {};
    case "bearer":
      return { Authorization: `Bearer ${auth.token}` };
    case "api_key_header":
      return { [auth.headerName]: auth.value };
    case "basic": {
      const encoded = Buffer.from(`${auth.username}:${auth.password}`).toString("base64");
      return { Authorization: `Basic ${encoded}` };
    }
  }
}

export interface InvokeResult {
  status: number;
  ok: boolean;
  body: string;
  truncated: boolean;
  url: string;
}

let allowLocalProdWarned = false;

function allowLocal(): boolean {
  const flag = getConfig("KEBAB_API_CONN_ALLOW_LOCAL");
  if (flag !== "1" && flag !== "true") return false;

  // SEC-A-02: refuse the dev-convenience flag in production. Vercel sets
  // VERCEL=1 on every deployment; NODE_ENV=production is the standard
  // Node signal. Either rules it out — opening loopback / RFC1918 in
  // prod would expose cloud metadata (169.254.169.254) and internal
  // services to any caller able to define a custom API connection.
  const isProd = getConfig("NODE_ENV") === "production" || getConfig("VERCEL") === "1";
  if (isProd) {
    if (!allowLocalProdWarned) {
      console.error(
        "[Doggybrain Security] KEBAB_API_CONN_ALLOW_LOCAL is ignored in production. " +
          "This flag is dev-only because it bypasses SSRF protection."
      );
      allowLocalProdWarned = true;
    }
    return false;
  }
  return true;
}

/** Test-only: reset the prod warning dedupe. */
export function __resetAllowLocalWarn(): void {
  allowLocalProdWarned = false;
}

/** Join baseUrl with a path, safely. */
function joinUrl(base: string, path: string): string {
  const trimmedBase = base.replace(/\/+$/, "");
  if (!path) return trimmedBase;
  const leading = path.startsWith("/") ? path : `/${path}`;
  return `${trimmedBase}${leading}`;
}

export async function invokeApiTool(
  connection: ApiConnection,
  tool: ApiTool,
  args: Record<string, unknown>
): Promise<InvokeResult> {
  // 1. Build URL + query
  const path = interpolatePath(tool.pathTemplate, args);
  const url = new URL(joinUrl(connection.baseUrl, path));
  const query = interpolateQuery(tool.queryTemplate, args);
  for (const [k, v] of Object.entries(query)) {
    url.searchParams.set(k, v);
  }

  // 2. SSRF guard — resolve DNS (closes the DNS-rebind hole: a public
  // hostname whose A/AAAA record points at 169.254.169.254 / 10.x / loopback
  // would otherwise slip past a syntactic-only check). The added lookup
  // latency is acceptable on these low-frequency, admin-defined fetches.
  // AGT-05: an API tool never calls this instance itself, even with the
  // local-network override on (`toolUrlSafety`), on any redirect hop.
  const safety = await isPublicUrl(
    url.toString(),
    toolUrlSafety({
      allowLoopback: allowLocal(),
      allowPrivateNetwork: allowLocal(),
      resolveDns: true,
    })
  );
  if (!safety.ok) {
    throw new Error(`URL rejected: ${safety.error.message}`);
  }

  // 3. Body
  let body: string | undefined;
  const hasBody = tool.method !== "GET" && tool.method !== "DELETE";
  if (hasBody && tool.bodyTemplate.trim()) {
    body = looksLikeJson(tool.bodyTemplate)
      ? interpolateJsonBody(tool.bodyTemplate, args)
      : interpolate(tool.bodyTemplate, args);
  }

  // 4. Headers
  const headers: Record<string, string> = {
    Accept: "application/json, */*",
    ...connection.headers,
    ...authHeaders(connection.auth),
  };
  if (body !== undefined && !headers["Content-Type"]) {
    // Best-effort Content-Type when the body parses as JSON.
    try {
      JSON.parse(body);
      headers["Content-Type"] = "application/json";
    } catch {
      headers["Content-Type"] = "text/plain; charset=utf-8";
    }
  }

  // 5. Fetch with timeout
  const timeoutMs = tool.timeoutMs || connection.timeoutMs || 30000;
  const init: RequestInit = {
    method: tool.method,
    headers,
  };
  if (body !== undefined) init.body = body;
  // SEC-08: manual redirects, SSRF re-check per hop, credentials dropped on
  // origin change (custom connection headers count as credentials).
  const { response: res } = await safeFetch(url.toString(), init, {
    timeoutMs,
    urlSafety: toolUrlSafety({
      allowLoopback: allowLocal(),
      allowPrivateNetwork: allowLocal(),
    }),
    sensitiveHeaders: [
      ...Object.keys(connection.headers ?? {}),
      ...Object.keys(authHeaders(connection.auth)),
    ],
  });

  // 6. Safe body read (capped)
  let text: string;
  let truncated = false;
  try {
    const buf = await res.arrayBuffer();
    truncated = buf.byteLength > MAX_RESPONSE_BYTES;
    const view = truncated ? new Uint8Array(buf.slice(0, MAX_RESPONSE_BYTES)) : new Uint8Array(buf);
    text = new TextDecoder("utf-8", { fatal: false }).decode(view);
  } catch {
    text = "";
  }

  return {
    status: res.status,
    ok: res.ok,
    body: text,
    truncated,
    url: url.toString(),
  };
}

/**
 * Helper used by the "Test connection" UI button — probes baseUrl without
 * hitting any tool. Returns { ok, status, ms, error }.
 */
export async function testApiConnection(
  connection: ApiConnection,
  probePath: string = "/"
): Promise<{ ok: boolean; status?: number; ms: number; error?: string }> {
  const url = joinUrl(connection.baseUrl, probePath);
  const safety = await isPublicUrl(url, {
    allowLoopback: allowLocal(),
    allowPrivateNetwork: allowLocal(),
    resolveDns: true,
  });
  if (!safety.ok) {
    return { ok: false, ms: 0, error: safety.error.message };
  }
  const headers: Record<string, string> = {
    Accept: "application/json, */*",
    ...connection.headers,
    ...authHeaders(connection.auth),
  };
  const started = Date.now();
  try {
    const { response: res } = await safeFetch(
      url,
      { method: "GET", headers },
      {
        timeoutMs: connection.timeoutMs || 30000,
        urlSafety: { allowLoopback: allowLocal(), allowPrivateNetwork: allowLocal() },
        sensitiveHeaders: [
          ...Object.keys(connection.headers ?? {}),
          ...Object.keys(authHeaders(connection.auth)),
        ],
      }
    );
    const ms = Date.now() - started;
    return { ok: res.ok, status: res.status, ms };
  } catch (err) {
    const ms = Date.now() - started;
    return { ok: false, ms, error: toMsg(err) };
  }
}

// Re-export for tests
export { interpolate, interpolatePath, interpolateJsonBody };
