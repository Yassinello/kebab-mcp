/**
 * In-memory Google Drive v3 fake for the Drive vault backend (Memory spec
 * v2, lot 2). Implements what the backend and Memory → Storage use:
 *
 *   GET    /drive/v3/files?q=…           list (the query subset the backend builds)
 *   GET    /drive/v3/files/:id           metadata, or content with ?alt=media
 *   POST   /drive/v3/files               create a folder (JSON metadata)
 *   PATCH  /drive/v3/files/:id           rename, move (add/removeParents), trash
 *   POST   /upload/drive/v3/files        create a file (uploadType=multipart)
 *   PATCH  /upload/drive/v3/files/:id    replace the content (uploadType=media)
 *   GET    oauth2.googleapis.com/tokeninfo   the token's scopes
 *
 * `md5Checksum` is the real MD5 of the bytes, `modifiedTime` advances with a
 * logical clock. Install with `vi.stubGlobal("fetch", drive.fetch)` or pass
 * `drive.fetch` to the backend. `calls` records every request; `failNext`
 * injects errors (rate limits); `pageSize` forces pagination.
 */
import { createHash } from "node:crypto";

const FOLDER = "application/vnd.google-apps.folder";

export interface FakeDriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  content: Buffer;
  modifiedTime: string;
  trashed: boolean;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function md5(b: Buffer): string {
  return createHash("md5").update(b).digest("hex");
}

/** Split `s` on `sep` outside quotes and parentheses. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      cur += c;
      if (c === "\\") {
        cur += s[++i] ?? "";
      } else if (c === "'") quoted = false;
      continue;
    }
    if (c === "'") quoted = true;
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (depth === 0 && s.startsWith(sep, i)) {
      out.push(cur.trim());
      cur = "";
      i += sep.length - 1;
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function unquote(lit: string): string {
  return lit.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

export class FakeGoogleDrive {
  files = new Map<string, FakeDriveFile>();
  calls: Array<{ method: string; url: string }> = [];
  scopes = "https://www.googleapis.com/auth/drive";
  pageSize = 1000;
  private seq = 0;
  clock = Date.parse("2026-11-01T00:00:00Z");
  private failures: Array<{ status: number; reason: string; match?: RegExp }> = [];

  constructor() {
    this.files.set("root", {
      id: "root",
      name: "My Drive",
      mimeType: FOLDER,
      parents: [],
      content: Buffer.alloc(0),
      modifiedTime: this.tick(),
      trashed: false,
    });
  }

  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  /** Make the next `count` matching requests fail (e.g. 429 rateLimitExceeded). */
  failNext(status: number, reason: string, count = 1, match?: RegExp): void {
    for (let i = 0; i < count; i++)
      this.failures.push({ status, reason, ...(match ? { match } : {}) });
  }

  addFolder(name: string, parent = "root"): string {
    const id = `fold${++this.seq}`;
    this.files.set(id, {
      id,
      name,
      mimeType: FOLDER,
      parents: [parent],
      content: Buffer.alloc(0),
      modifiedTime: this.tick(),
      trashed: false,
    });
    return id;
  }

  addFile(name: string, content: string, parent: string, mimeType = "text/markdown"): string {
    const id = `file${++this.seq}`;
    this.files.set(id, {
      id,
      name,
      mimeType,
      parents: [parent],
      content: Buffer.from(content, "utf8"),
      modifiedTime: this.tick(),
      trashed: false,
    });
    return id;
  }

  /** Change a file's content as Obsidian through Drive for desktop would. */
  editFile(id: string, content: string): void {
    const f = this.files.get(id)!;
    f.content = Buffer.from(content, "utf8");
    f.modifiedTime = this.tick();
  }

  /** path (relative to `root`) → content, for live non-folder files. */
  snapshot(root: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (id: string, prefix: string) => {
      for (const f of this.files.values()) {
        if (f.trashed || !f.parents.includes(id)) continue;
        const p = prefix ? `${prefix}/${f.name}` : f.name;
        if (f.mimeType === FOLDER) walk(f.id, p);
        else out[p] = f.content.toString("utf8");
      }
    };
    walk(root, "");
    return out;
  }

  private meta(f: FakeDriveFile) {
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      trashed: f.trashed,
      modifiedTime: f.modifiedTime,
      lastModifyingUser: { displayName: "Owner" },
      capabilities: { canAddChildren: f.mimeType === FOLDER },
      ...(f.mimeType === FOLDER
        ? {}
        : { md5Checksum: md5(f.content), size: String(f.content.length) }),
    };
  }

  private matches(f: FakeDriveFile, q: string): boolean {
    return splitTop(q, " and ").every((clause) => {
      if (clause.startsWith("(") && clause.endsWith(")")) {
        return splitTop(clause.slice(1, -1), " or ").some((c) => this.matches(f, c));
      }
      let m: RegExpMatchArray | null;
      if ((m = clause.match(/^('(?:[^'\\]|\\.)*') in parents$/))) {
        return f.parents.includes(unquote(m[1]!));
      }
      if (clause === "trashed = false") return !f.trashed;
      if ((m = clause.match(/^name = ('(?:[^'\\]|\\.)*')$/))) return f.name === unquote(m[1]!);
      if ((m = clause.match(/^mimeType = ('(?:[^'\\]|\\.)*')$/))) {
        return f.mimeType === unquote(m[1]!);
      }
      if ((m = clause.match(/^mimeType != ('(?:[^'\\]|\\.)*')$/))) {
        return f.mimeType !== unquote(m[1]!);
      }
      if ((m = clause.match(/^fullText contains ('(?:[^'\\]|\\.)*')$/))) {
        const t = unquote(m[1]!).toLowerCase();
        return (
          f.name.toLowerCase().includes(t) || f.content.toString("utf8").toLowerCase().includes(t)
        );
      }
      throw new Error(`fake drive: unsupported clause ${clause}`);
    });
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    );
    const method = (init?.method ?? "GET").toUpperCase();
    this.calls.push({ method, url: url.pathname + url.search });
    const failure = this.failures.find((f) => !f.match || f.match.test(url.href));
    if (failure) {
      this.failures.splice(this.failures.indexOf(failure), 1);
      return json(
        {
          error: {
            code: failure.status,
            message: failure.reason,
            errors: [{ reason: failure.reason }],
          },
        },
        failure.status
      );
    }
    if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/tokeninfo") {
      return json({ scope: this.scopes, expires_in: 3000 });
    }
    const body = init?.body;
    const raw =
      body === undefined || body === null
        ? Buffer.alloc(0)
        : typeof body === "string"
          ? Buffer.from(body, "utf8")
          : Buffer.from(body as Uint8Array);
    let m: RegExpMatchArray | null;

    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      let list = [...this.files.values()].filter((f) => f.id !== "root" && this.matches(f, q));
      if ((url.searchParams.get("orderBy") ?? "").startsWith("modifiedTime desc")) {
        list.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1));
      }
      const size = Math.min(Number(url.searchParams.get("pageSize") ?? 100), this.pageSize);
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const page = list.slice(start, start + size);
      list = page;
      const next =
        start + size <
        [...this.files.values()].filter((f) => f.id !== "root" && this.matches(f, q)).length;
      return json({
        files: list.map((f) => this.meta(f)),
        ...(next ? { nextPageToken: String(start + size) } : {}),
      });
    }
    if (url.pathname === "/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(raw.toString("utf8")) as {
        name: string;
        mimeType: string;
        parents: string[];
      };
      const id =
        meta.mimeType === FOLDER
          ? this.addFolder(meta.name, meta.parents[0])
          : this.addFile(meta.name, "", meta.parents[0]!, meta.mimeType);
      return json(this.meta(this.files.get(id)!));
    }
    if ((m = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f) return json({ error: { code: 404, message: "File not found" } }, 404);
      if (method === "GET") {
        if (url.searchParams.get("alt") === "media") {
          if (f.trashed) return json({ error: { code: 404, message: "File not found" } }, 404);
          return new Response(new Uint8Array(f.content), { status: 200 });
        }
        return json(this.meta(f));
      }
      if (method === "PATCH") {
        const patch = raw.length
          ? (JSON.parse(raw.toString("utf8")) as { name?: string; trashed?: boolean })
          : {};
        if (patch.name !== undefined) f.name = patch.name;
        if (patch.trashed !== undefined) f.trashed = patch.trashed;
        const add = url.searchParams.get("addParents");
        const remove = url.searchParams.get("removeParents");
        if (remove) f.parents = f.parents.filter((p) => p !== remove);
        if (add) f.parents.push(add);
        f.modifiedTime = this.tick();
        return json(this.meta(f));
      }
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
      const ct = String((init?.headers as Record<string, string>)?.["Content-Type"] ?? "");
      const boundary = /boundary=([^;]+)/.exec(ct)?.[1];
      if (!boundary) return json({ error: { code: 400, message: "no boundary" } }, 400);
      const text = raw.toString("utf8");
      const parts = text.split(`--${boundary}`).slice(1, -1);
      const partBody = (p: string) => p.slice(p.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "");
      const meta = JSON.parse(partBody(parts[0]!)) as {
        name: string;
        parents: string[];
        mimeType: string;
      };
      const id = this.addFile(meta.name, partBody(parts[1]!), meta.parents[0]!, meta.mimeType);
      return json(this.meta(this.files.get(id)!));
    }
    if ((m = url.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/)) && method === "PATCH") {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f || f.trashed) return json({ error: { code: 404, message: "File not found" } }, 404);
      f.content = raw;
      f.modifiedTime = this.tick();
      return json(this.meta(f));
    }
    return json(
      { error: { code: 404, message: `fake drive: unhandled ${method} ${url.pathname}` } },
      404
    );
  };
}
