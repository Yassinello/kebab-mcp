/**
 * Memory spec v2, lot 2 (MST-02): a small Google Drive v3 REST client for
 * the Drive vault backend — plain `fetch`, no dependency.
 *
 * - Bearer token from a callback (the Google connector account's refresh
 *   token mints it, `../../google/lib/google-auth.ts`); on a 401 the token
 *   is minted again once.
 * - Retries with exponential backoff and jitter (honouring `Retry-After`) on
 *   429, 5xx and the 403s Drive uses for rate limits (`rateLimitExceeded`,
 *   `userRateLimitExceeded`): Drive's per-user quota is generous, but a
 *   full reindex or a storage copy reads hundreds of files in a burst.
 * - Typed errors: `DriveApiError` with the HTTP status and Drive's reason.
 */

import { toMsg } from "@/core/error-utils";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
export const FOLDER_MIME = "application/vnd.google-apps.folder";

/** Metadata fields read for every file. */
export const FILE_FIELDS =
  "id,name,mimeType,md5Checksum,size,modifiedTime,parents,trashed,lastModifyingUser(displayName)";

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  md5Checksum?: string;
  size?: string;
  modifiedTime?: string;
  parents?: string[];
  trashed?: boolean;
  lastModifyingUser?: { displayName?: string };
}

export class DriveApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null
  ) {
    super(message);
    this.name = "DriveApiError";
  }
}

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "backendError"]);

export interface DriveClientDeps {
  /** A valid access token; `force` asks for a fresh one (after a 401). */
  token(force?: boolean): Promise<string>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface DriveRequest {
  method?: string;
  body?: string | Buffer;
  contentType?: string;
}

export interface DriveClient {
  /** JSON response (or null for an empty body). Throws DriveApiError on failure. */
  json<T>(url: string, req?: DriveRequest): Promise<T>;
  /** Raw text response (file content). */
  text(url: string, req?: DriveRequest): Promise<string>;
}

function reasonOf(body: string): { reason: string | null; message: string } {
  try {
    const j = JSON.parse(body) as {
      error?: { message?: string; errors?: Array<{ reason?: string }>; status?: string };
      error_description?: string;
    };
    return {
      reason: j.error?.errors?.[0]?.reason ?? j.error?.status ?? null,
      message: j.error?.message ?? j.error_description ?? body.slice(0, 200),
    };
  } catch {
    return { reason: null, message: body.slice(0, 200) };
  }
}

export function createDriveClient(deps: DriveClientDeps): DriveClient {
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 4;
  const timeoutMs = deps.timeoutMs ?? 20_000;

  async function send(url: string, req: DriveRequest = {}): Promise<Response> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await deps.token(refreshed);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = await doFetch(url, {
          method: req.method ?? "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(req.contentType ? { "Content-Type": req.contentType } : {}),
          },
          ...(req.body !== undefined
            ? { body: typeof req.body === "string" ? req.body : new Uint8Array(req.body) }
            : {}),
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        if (attempt < maxRetries) {
          await sleep(backoff(attempt, null));
          continue;
        }
        throw new DriveApiError(`Google Drive could not be reached: ${toMsg(err)}`, 0, "network");
      }
      clearTimeout(timer);
      if (res.ok) return res;
      const body = await res.text();
      const { reason, message } = reasonOf(body);
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        continue;
      }
      const retryable =
        res.status === 429 ||
        res.status >= 500 ||
        (res.status === 403 && reason !== null && RATE_REASONS.has(reason));
      if (retryable && attempt < maxRetries) {
        await sleep(backoff(attempt, res.headers.get("retry-after")));
        continue;
      }
      throw new DriveApiError(`Google Drive ${res.status}: ${message}`, res.status, reason);
    }
  }

  return {
    async json<T>(url: string, req?: DriveRequest): Promise<T> {
      const res = await send(url, req);
      const text = await res.text();
      return (text ? JSON.parse(text) : null) as T;
    },
    async text(url: string, req?: DriveRequest): Promise<string> {
      return (await send(url, req)).text();
    },
  };
}

function backoff(attempt: number, retryAfter: string | null): number {
  const s = retryAfter === null ? NaN : Number(retryAfter);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 30_000);
  return Math.min(500 * 2 ** attempt, 8_000) + Math.floor(Math.random() * 250);
}

/** A string literal for a Drive query (`name = '...'`). */
export function driveQuoted(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** `multipart/related` body for a file creation (metadata + content). */
export function multipartBody(
  metadata: Record<string, unknown>,
  content: string
): { body: Buffer; contentType: string } {
  const boundary = `doggybrain${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n`,
      "utf8"
    ),
    Buffer.from(content, "utf8"),
    Buffer.from(`\r\n--${boundary}--`, "utf8"),
  ]);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}
