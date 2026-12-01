/**
 * "Take your brain to go" / "Bring your brain" — a whole Doggybrain moved
 * from one instance (A) to another (B), both on an in-memory KV.
 *
 * Covered: round trip with and without secrets, wrong passphrase, tampered
 * file (checksum), version mismatch, merge (keep) vs replace, resume after
 * an interruption, what is never exported, profiles and AI clients.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { makeMemoryKV } from "@/connectors/vault/lib/__tests__/memory-kv";

interface Instance {
  kv: ReturnType<typeof makeMemoryKV>;
  env: Record<string, string>;
}
const makeInstance = (): Instance => ({ kv: makeMemoryKV({ shared: true }), env: {} });
const cur: { i: Instance } = { i: makeInstance() };

vi.mock("@/core/kv-store", async (orig) => ({
  ...(await orig<typeof import("@/core/kv-store")>()),
  getKVStore: () => cur.i.kv,
  getTenantKVStore: () => cur.i.kv,
}));
vi.mock("@/core/request-context", async (orig) => ({
  ...(await orig<typeof import("@/core/request-context")>()),
  getContextKVStore: () => cur.i.kv,
  getCurrentTenantId: () => null,
}));
vi.mock("@/core/config-facade", async (orig) => ({
  ...(await orig<typeof import("@/core/config-facade")>()),
  getConfig: (key: string) => cur.i.env[key],
}));
vi.mock("@/core/config", () => ({
  getInstanceConfigAsync: async () => ({ contextPath: "System/context.md", displayName: "Ana" }),
}));
vi.mock("@/connectors/vault/lib/search/credentials", () => ({
  saveDashboardCredentials: async (vars: Record<string, string>) => {
    for (const [k, v] of Object.entries(vars)) {
      cur.i.env[k] = v;
      await cur.i.kv.set(`cred:${k}`, v);
    }
    return { ok: true, storage: "kv" };
  },
}));
vi.mock("@/core/first-run", () => ({
  getBootstrapAuthToken: () => null,
  isClaimer: async () => false,
}));

import { buildBrainExport, DATA_FILES, RECONNECT_KEY, sha256Hex } from "@/core/brain-file";
import {
  applyImportFile,
  BrainImportError,
  inspectFile,
  readImportJob,
  startImport,
  stepImport,
  validateManifest,
  nextFile,
  type CategoryReport,
  type Strategy,
} from "@/core/brain-import";
import { saveProfile, getProfileContent } from "@/core/profiles";
import { createBrainProfile, getBrainProfile, deleteBrainProfile } from "@/core/brain-profiles";
import { getVaultBackend } from "@/connectors/vault/lib/select";
import { planImport, applyImport } from "@/connectors/skills/lib/importer";
import { listSkills, getSkillFiles, setSkillFiles } from "@/connectors/skills/store";
import { __resetVaultStorageSnapshotForTests } from "@/core/vault-storage";
import { tokenId } from "@/core/auth";

const PASS = "correct horse battery staple";

function use(i: Instance) {
  cur.i = i;
  __resetVaultStorageSnapshotForTests();
}

async function seedA(): Promise<Instance> {
  const a = makeInstance();
  use(a);
  await saveProfile("default", "# Me\nI run a bakery.");
  await saveProfile("captain", "# Captain hat");
  const plan = await planImport({
    skillMd: "---\nname: meeting-prep\ndescription: Use before a meeting.\n---\n# Prep\nDo it.",
  });
  if (!plan.ok) throw new Error(plan.error);
  await applyImport(plan.items);
  const skill = (await listSkills())[0]!;
  await setSkillFiles(skill.id, { "checklist.md": "- agenda" });
  const vault = getVaultBackend();
  await vault.write("Notes/idea.md", "# Idea\nLinks to [[Other]].");
  for (let n = 0; n < 12; n++) await vault.write(`Daily/${n}.md`, `# Day ${n}`);
  await vault.write(
    "Memory/bakery.md",
    "# Bakery\n\n## Observations\n- [fact] Opens at 7 #work\n- [fact] Closed on Mondays\n"
  );
  const kv = a.kv;
  await kv.set("settings:displayName", "Alex");
  await kv.set("settings:timezone", "Europe/Paris");
  await kv.set("tool:disabled:vault_delete", "1");
  await kv.set("custom-tools:all", JSON.stringify([{ id: "ct_1", name: "daily_brief" }]));
  await kv.set(
    "api:connections",
    JSON.stringify([
      {
        id: "conn_1",
        name: "Weather",
        baseUrl: "https://api.weather.example/v1",
        auth: { type: "bearer", token: "SECRET-TOKEN-VALUE" },
        headers: { Accept: "application/json" },
        timeoutMs: 30000,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      },
    ])
  );
  await kv.set("api:tools", JSON.stringify([{ id: "tool_1", connectionId: "conn_1", name: "f" }]));
  // Credentials: in the store and in the host's environment.
  await kv.set("cred:SLACK_BOT_TOKEN", "xoxb-secret");
  await kv.set("cred:acct:slack:__index__", JSON.stringify({ accounts: ["work"] }));
  await kv.set("cred:acct:slack:work", JSON.stringify({ SLACK_BOT_TOKEN: "xoxb-work" }));
  a.env.SLACK_BOT_TOKEN = "xoxb-secret";
  a.env.GITHUB_TOKEN = "ghp_envsecret";
  a.env.GITHUB_DEFAULT_REPO = "alex/notes";
  // Never exported.
  a.env.MCP_AUTH_TOKEN = "main-key-of-a-1234567890";
  a.env.ADMIN_AUTH_TOKEN = "admin-key-of-a-123456";
  await kv.set("cred:UPSTASH_REDIS_REST_TOKEN", "upstash-secret");
  await kv.set("oauth:at:abc", "{}");
  await kv.set("oauth:client:xyz", JSON.stringify({ secret: "client-secret" }));
  await kv.set("mymcp:firstrun:bootstrap", "boot-secret");
  await kv.set("audit:2026-11-30:1", "{}");
  await kv.set("budget:dev:2026-11-30", "3");
  await kv.set("usage:calls", "9");
  await kv.set("vsearch:meta", "{}");
  await kv.set(
    `devices:${tokenId("main-key-of-a-1234567890")}`,
    JSON.stringify({ label: "Laptop", createdAt: "2026-11-01T00:00:00.000Z", profileId: "default" })
  );
  await createBrainProfile({ name: "Work", mode: "read" });
  return a;
}

function unzip(zip: Uint8Array): { manifest: unknown; files: Record<string, string> } {
  const raw = unzipSync(zip);
  const files: Record<string, string> = {};
  for (const [p, b] of Object.entries(raw)) files[p] = strFromU8(b);
  return { manifest: JSON.parse(files["manifest.json"]!) as unknown, files };
}

/** What the browser does: inspect every file, start, apply in order, reindex. */
async function bringBrain(
  zip: Uint8Array,
  opts: {
    strategy?: Strategy;
    passphrase?: string;
    skipSecrets?: boolean;
    budgetMs?: number;
    stopAfterApplies?: number;
    confirmRights?: boolean;
    confirmStorage?: boolean;
  } = {}
): Promise<{ reports: CategoryReport[]; applies: number }> {
  const { manifest, files } = unzip(zip);
  const m = validateManifest(manifest);
  const reports: CategoryReport[] = [];
  for (const path of Object.keys(m.files)) {
    if (path === DATA_FILES.secrets && !opts.passphrase) continue;
    reports.push(await inspectFile(m, path, files[path]!, { passphrase: opts.passphrase }));
  }
  let job = await startImport(manifest, opts.strategy ?? "keep", {
    confirmRights: opts.confirmRights === true,
    confirmStorage: opts.confirmStorage === true,
  });
  let applies = 0;
  for (;;) {
    const next = nextFile(job);
    if (!next) break;
    if (opts.stopAfterApplies !== undefined && applies >= opts.stopAfterApplies) {
      return { reports, applies };
    }
    job = await applyImportFile(
      next,
      next === DATA_FILES.secrets && opts.skipSecrets ? null : files[next]!,
      {
        passphrase: opts.passphrase,
        skip: next === DATA_FILES.secrets && opts.skipSecrets === true,
        ...(opts.budgetMs !== undefined ? { budgetMs: opts.budgetMs } : {}),
      }
    );
    applies++;
  }
  for (let i = 0; i < 20 && job.phase !== "done"; i++)
    job = (await stepImport({ budgetMs: 5_000 }))!;
  expect(job.phase).toBe("done");
  return { reports, applies };
}

let a: Instance;
let zipPlain: Uint8Array;

beforeEach(async () => {
  a = await seedA();
  zipPlain = await buildBrainExport({ notes: "include" });
});

describe("Take your brain to go — the file", () => {
  it("holds a manifest with checksums of every file and the counts", () => {
    const { manifest, files } = unzip(zipPlain);
    const m = validateManifest(manifest);
    expect(m.version).toBe(1);
    expect(m.secrets.included).toBe(false);
    expect(files[DATA_FILES.secrets]).toBeUndefined();
    for (const [path, f] of Object.entries(m.files)) {
      expect(sha256Hex(files[path]!)).toBe(f.sha256);
    }
    expect(m.counts.notes).toBe(14);
    expect(m.counts.memory).toBe(2);
    expect(m.counts.skills).toBe(1);
    expect(m.counts.profiles).toBeGreaterThanOrEqual(2);
    expect(files["README.txt"]).toContain("Never in this file");
  });

  it("never carries the instance's keys, client tokens, audit, budgets or derived data", () => {
    const all = Object.values(unzip(zipPlain).files).join("\n");
    for (const secret of [
      "main-key-of-a-1234567890",
      "admin-key-of-a-123456",
      "upstash-secret",
      "client-secret",
      "boot-secret",
      "xoxb-secret",
      "xoxb-work",
      "ghp_envsecret",
      "SECRET-TOKEN-VALUE",
    ]) {
      expect(all).not.toContain(secret);
    }
    for (const key of [
      "oauth:",
      "mymcp:firstrun:",
      "audit:",
      "budget:",
      "usage:",
      "vsearch:",
      "devices:",
    ]) {
      expect(all).not.toContain(`"${key}`);
    }
    // Non-secret connector settings do travel.
    expect(all).toContain("alex/notes");
  });

  it("with secrets: an encrypted block, never the plain values", async () => {
    const zip = await buildBrainExport({ notes: "include", passphrase: PASS });
    const { manifest, files } = unzip(zip);
    const m = validateManifest(manifest);
    expect(m.secrets.included).toBe(true);
    expect(m.secrets.count).toBeGreaterThanOrEqual(4);
    const sealed = JSON.parse(files[DATA_FILES.secrets]!) as Record<string, unknown>;
    expect(sealed.cipher).toBe("aes-256-gcm");
    expect((sealed.kdf as { name: string }).name).toBe("scrypt");
    const all = Object.values(files).join("\n");
    expect(all).not.toContain("xoxb-secret");
    expect(all).not.toContain("ghp_envsecret");
    expect(all).not.toContain("main-key-of-a-1234567890");
    expect(all).not.toContain(PASS);
  });
});

describe("Bring your brain — round trip", () => {
  it("without secrets: everything but the keys arrives; clients come back to reconnect", async () => {
    const b = makeInstance();
    b.env.MCP_AUTH_TOKEN = "main-key-of-b-0987654321";
    use(b);
    const { reports } = await bringBrain(zipPlain);
    const notes = reports.find((r) => r.category === "notes" && r.total > 0)!;
    expect(notes.added).toBe(14);

    expect(await getProfileContent("default")).toBe("# Me\nI run a bakery.");
    expect(await getProfileContent("captain")).toBe("# Captain hat");
    const skills = await listSkills();
    expect(skills.map((s) => s.name)).toContain("meeting-prep");
    expect(await getSkillFiles(skills[0]!.id)).toEqual({ "checklist.md": "- agenda" });
    expect((await getVaultBackend().read("Memory/bakery.md")).content).toContain("Opens at 7");
    expect((await getVaultBackend().read("Daily/11.md")).content).toBe("# Day 11");
    expect(await b.kv.get("settings:displayName")).toBe("Alex");
    expect(await b.kv.get("tool:disabled:vault_delete")).toBe("1");
    expect(JSON.parse((await b.kv.get("custom-tools:all"))!)).toEqual([
      { id: "ct_1", name: "daily_brief" },
    ]);
    const conns = JSON.parse((await b.kv.get("api:connections"))!) as Array<{
      auth: { type: string };
    }>;
    expect(conns[0]!.auth.type).toBe("none");
    expect(b.env.GITHUB_DEFAULT_REPO).toBe("alex/notes");
    // No secret, and the main key is untouched.
    expect(b.env.SLACK_BOT_TOKEN).toBeUndefined();
    expect(b.env.GITHUB_TOKEN).toBeUndefined();
    expect(await b.kv.get("cred:acct:slack:work")).toBeNull();
    expect(b.env.MCP_AUTH_TOKEN).toBe("main-key-of-b-0987654321");
    // Profiles keep their rules; clients are entries to reconnect, never devices.
    expect((await getBrainProfile("work"))?.mode).toBe("read");
    expect([...b.kv.store.keys()].some((k) => k.startsWith("devices:"))).toBe(false);
    const reconnect = JSON.parse((await b.kv.get(RECONNECT_KEY))!) as Array<{ label: string }>;
    expect(reconnect.map((c) => c.label)).toEqual(["Laptop"]);
    // The search index was rebuilt from the imported notes.
    expect([...b.kv.store.keys()].some((k) => k.startsWith("vsearch:"))).toBe(true);
  });

  it("with secrets and the right passphrase: the keys arrive too", async () => {
    use(a);
    const zip = await buildBrainExport({ notes: "include", passphrase: PASS });
    const b = makeInstance();
    use(b);
    await bringBrain(zip, { passphrase: PASS });
    expect(b.env.SLACK_BOT_TOKEN).toBe("xoxb-secret");
    expect(b.env.GITHUB_TOKEN).toBe("ghp_envsecret");
    expect(b.env.UPSTASH_REDIS_REST_TOKEN).toBeUndefined();
    expect(b.env.MCP_AUTH_TOKEN).toBeUndefined();
    expect(await b.kv.get("cred:acct:slack:work")).toBe(
      JSON.stringify({ SLACK_BOT_TOKEN: "xoxb-work" })
    );
    const conns = JSON.parse((await b.kv.get("api:connections"))!) as Array<{
      auth: { type: string; token?: string };
    }>;
    expect(conns[0]!.auth).toEqual({ type: "bearer", token: "SECRET-TOKEN-VALUE" });
  });

  it("S1: secrets sealed with A's master key travel decrypted, then sealed with B's key", async () => {
    const { MASTER_KEY_ENV, isSealedValue, loadSecretBox } = await import("@/core/secret-box");
    const { encryptPlaintextCredentials, resetHydrationFlag } =
      await import("@/core/credential-store");
    const { randomBytes } = await import("node:crypto");
    const saved = process.env[MASTER_KEY_ENV];
    try {
      use(a);
      resetHydrationFlag();
      process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
      await encryptPlaintextCredentials(a.kv);
      expect(isSealedValue(await a.kv.get("cred:acct:slack:work"))).toBe(true);
      const zip = await buildBrainExport({ notes: "include", passphrase: PASS });

      const b = makeInstance();
      use(b);
      resetHydrationFlag();
      process.env[MASTER_KEY_ENV] = randomBytes(32).toString("base64");
      await bringBrain(zip, { passphrase: PASS });
      const stored = (await b.kv.get("cred:acct:slack:work"))!;
      expect(isSealedValue(stored)).toBe(true);
      const box = await loadSecretBox(b.kv, null);
      expect(box.open("cred:acct:slack:work", stored)).toBe(
        JSON.stringify({ SLACK_BOT_TOKEN: "xoxb-work" })
      );
      // The account index holds no secret and stays readable.
      expect(isSealedValue(await b.kv.get("cred:acct:slack:__index__"))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env[MASTER_KEY_ENV];
      else process.env[MASTER_KEY_ENV] = saved;
      resetHydrationFlag();
    }
  });

  it("refuses a wrong passphrase, and the import can leave the secrets out", async () => {
    use(a);
    const zip = await buildBrainExport({ notes: "include", passphrase: PASS });
    const { manifest, files } = unzip(zip);
    const b = makeInstance();
    use(b);
    const m = validateManifest(manifest);
    await expect(
      inspectFile(m, DATA_FILES.secrets, files[DATA_FILES.secrets]!, {
        passphrase: "wrong passphrase!",
      })
    ).rejects.toMatchObject({ code: "wrong_passphrase" });

    let job = await startImport(manifest, "keep");
    while (nextFile(job) !== DATA_FILES.secrets) {
      const n = nextFile(job)!;
      job = await applyImportFile(n, files[n]!);
    }
    await expect(
      applyImportFile(DATA_FILES.secrets, files[DATA_FILES.secrets]!, {
        passphrase: "nope nope nope",
      })
    ).rejects.toBeInstanceOf(BrainImportError);
    expect(nextFile((await readImportJob())!)).toBe(DATA_FILES.secrets);
    job = await applyImportFile(DATA_FILES.secrets, null, { skip: true });
    expect(job.secretsSkipped).toBe(true);
    expect(nextFile(job)).toBe(DATA_FILES.settings);
    expect(b.env.SLACK_BOT_TOKEN).toBeUndefined();
  });

  it("refuses a tampered file (checksum) and a crafted key slipped into a category", async () => {
    const { manifest, files } = unzip(zipPlain);
    const m = validateManifest(manifest);
    const b = makeInstance();
    use(b);
    const changed = files[DATA_FILES.skills]!.replace("meeting-prep", "meeting-pwn");
    await expect(inspectFile(m, DATA_FILES.skills, changed)).rejects.toMatchObject({
      code: "checksum",
    });
    await startImport(manifest, "keep");
    const aboutTampered = files[DATA_FILES.about]!.replace("bakery", "b4kery");
    await expect(applyImportFile(DATA_FILES.about, aboutTampered)).rejects.toMatchObject({
      code: "checksum",
    });

    // A re-signed file (checksums recomputed) still cannot write an authorization key.
    const about = JSON.parse(files[DATA_FILES.about]!) as {
      items: Array<{ keys: Record<string, string> }>;
    };
    about.items[0]!.keys["devices:deadbeef"] = JSON.stringify({ label: "x", access: "full" });
    const crafted = JSON.stringify(about);
    const m2 = { ...(manifest as Record<string, unknown>) };
    const filesList = { ...(m2.files as Record<string, { sha256: string; bytes: number }>) };
    filesList[DATA_FILES.about] = { sha256: sha256Hex(crafted), bytes: crafted.length };
    m2.files = filesList;
    m2.id = "ab".repeat(12);
    const rezip = zipSync({
      ...Object.fromEntries(Object.entries(files).map(([p, c]) => [p, strToU8(c)])),
      [DATA_FILES.about]: strToU8(crafted),
      "manifest.json": strToU8(JSON.stringify(m2)),
    });
    const { cancelImport } = await import("@/core/brain-import");
    await cancelImport();
    await bringBrain(rezip);
    expect(await b.kv.get("devices:deadbeef")).toBeNull();
    // The whole entry carrying the foreign key is refused; the rest arrives.
    expect(await getProfileContent("captain")).toBeNull();
    expect(await getProfileContent("default")).toBe("# Me\nI run a bakery.");
    expect((await readImportJob())!.results.about?.failed).toBe(1);
  });

  it("refuses a file made by a newer version, and anything that is not a brain file", () => {
    const { manifest } = unzip(zipPlain);
    expect(() => validateManifest({ ...(manifest as object), version: 2 })).toThrow(
      /newer Doggybrain/
    );
    expect(() => validateManifest({ format: "something-else" })).toThrow(
      /not a Doggybrain brain file/
    );
    expect(() =>
      validateManifest({
        ...(manifest as object),
        files: { "../../etc/passwd": { sha256: "0".repeat(64), bytes: 1 } },
      })
    ).toThrow(/damaged/);
  });
});

describe("Bring your brain — merge strategies", () => {
  async function seedB(): Promise<Instance> {
    const b = makeInstance();
    use(b);
    await saveProfile("default", "# B\nAlready here.");
    await b.kv.set("settings:displayName", "Bea");
    await getVaultBackend().write("Notes/idea.md", "# B's own idea");
    await b.kv.set("custom-tools:all", JSON.stringify([{ id: "ct_b", name: "b_tool" }]));
    return b;
  }

  it("keep (default): what is here stays, what is missing is added, nothing is deleted", async () => {
    const b = await seedB();
    const { reports } = await bringBrain(zipPlain, { strategy: "keep" });
    const about = reports.find((r) => r.category === "about")!;
    expect(about.conflicts).toBe(1);
    expect(await getProfileContent("default")).toBe("# B\nAlready here.");
    expect(await getProfileContent("captain")).toBe("# Captain hat");
    expect(await b.kv.get("settings:displayName")).toBe("Bea");
    expect((await getVaultBackend().read("Notes/idea.md")).content).toBe("# B's own idea");
    const tools = JSON.parse((await b.kv.get("custom-tools:all"))!) as Array<{ id: string }>;
    expect(tools.map((t) => t.id).sort()).toEqual(["ct_1", "ct_b"]);
    const job = (await readImportJob())!;
    expect(job.results.about?.kept).toBe(1);
    expect(job.results.notes?.kept).toBe(1);
  });

  it("replace: the file wins on conflicts, still nothing is deleted", async () => {
    const b = await seedB();
    await bringBrain(zipPlain, { strategy: "replace" });
    expect(await getProfileContent("default")).toBe("# Me\nI run a bakery.");
    expect(await b.kv.get("settings:displayName")).toBe("Alex");
    expect((await getVaultBackend().read("Notes/idea.md")).content).toContain("Links to [[Other]]");
    const tools = JSON.parse((await b.kv.get("custom-tools:all"))!) as Array<{ id: string }>;
    expect(tools.map((t) => t.id).sort()).toEqual(["ct_1", "ct_b"]);
  });

  it("never re-creates a profile deleted here, and keeps an existing one unless replacing", async () => {
    const b = makeInstance();
    use(b);
    const mine = await createBrainProfile({ name: "Work", mode: "full" });
    expect(mine.id).toBe("work");
    await bringBrain(zipPlain, { strategy: "keep" });
    expect((await getBrainProfile("work"))?.mode).toBe("full");

    const c = makeInstance();
    use(c);
    await createBrainProfile({ name: "Work", mode: "full" });
    await deleteBrainProfile("work");
    await bringBrain(zipPlain, { strategy: "replace" });
    expect(await getBrainProfile("work")).toBeNull();
    expect((await readImportJob())!.warnings.join(" ")).toMatch(/deleted on this instance before/);
  });
});

describe("Bring your brain — resumable", () => {
  it("continues after an interruption, inside a part of notes and between files", async () => {
    const b = makeInstance();
    use(b);
    // Stop after three files, as if the page was closed.
    await bringBrain(zipPlain, { stopAfterApplies: 3 });
    const job = (await readImportJob())!;
    expect(job.done).toHaveLength(3);

    // A notes part cut by the time budget keeps its cursor.
    const { manifest, files } = unzip(zipPlain);
    let j = await startImport(manifest, "keep"); // same file: the job resumes
    expect(j.done).toHaveLength(3);
    while (nextFile(j) && !nextFile(j)!.startsWith("notes/")) {
      const n = nextFile(j)!;
      j = await applyImportFile(n, files[n]!);
    }
    const part = nextFile(j)!;
    let ticks = 0;
    j = await applyImportFile(part, files[part]!, { budgetMs: 1000, now: () => (ticks += 150) });
    expect(j.cursor?.file).toBe(part);
    expect(j.cursor!.index).toBeGreaterThan(0);
    expect(nextFile(j)).toBe(part);

    // Another file is refused while this import is unfinished.
    const other = JSON.parse(files["manifest.json"]!) as Record<string, unknown>;
    await expect(startImport({ ...other, id: "cd".repeat(12) }, "keep")).rejects.toMatchObject({
      code: "busy",
    });

    // Finish with the same file.
    const done = await bringBrain(zipPlain);
    expect(done.applies).toBeGreaterThan(0);
    const final = (await readImportJob())!;
    expect(final.results.notes?.added).toBe(14);
    expect(final.results.notes?.failed ?? 0).toBe(0);
    expect((await getVaultBackend().read("Daily/0.md")).content).toBe("# Day 0");
  });
});

describe("Bring your brain — notes kept where they are", () => {
  it("references the GitHub storage instead of copying the notes; the token travels as a secret", async () => {
    use(a);
    await a.kv.set(
      "settings:vaultStorage",
      JSON.stringify({
        kind: "github",
        github: { repo: "alex/vault", branch: "main", root: "" },
        drive: null,
      })
    );
    a.env.KEBAB_VAULT_GITHUB_TOKEN = "ghp_vault_token";
    use(a);
    const zip = await buildBrainExport({ notes: "reference", passphrase: PASS });
    const { manifest, files } = unzip(zip);
    const m = validateManifest(manifest);
    expect(m.notes).toMatchObject({ mode: "referenced", storage: "github", count: 0, parts: 0 });
    expect(m.notes.github?.repo).toBe("alex/vault");
    expect(Object.keys(files).some((p) => p.startsWith("notes/part-"))).toBe(false);
    expect(Object.values(files).join("\n")).not.toContain("ghp_vault_token");

    const b = makeInstance();
    use(b);
    const report = await inspectFile(m, DATA_FILES.notesIndex, files[DATA_FILES.notesIndex]!);
    expect(report.notes.join(" ")).toMatch(/stay in GitHub \(alex\/vault\)/);
    // The storage of the file is applied once the owner confirmed it.
    let job = await startImport(manifest, "keep", { confirmStorage: true });
    while (nextFile(job)) {
      const n = nextFile(job)!;
      job = await applyImportFile(n, files[n]!, { passphrase: PASS });
    }
    expect(job.phase).toBe("index");
    const setting = JSON.parse((await b.kv.get("settings:vaultStorage"))!) as { kind: string };
    expect(setting.kind).toBe("github");
    expect(b.env.KEBAB_VAULT_GITHUB_TOKEN).toBe("ghp_vault_token");
  });

  it("with the notes in the file, the storage in use here stays", async () => {
    use(a);
    await a.kv.set(
      "settings:vaultStorage",
      JSON.stringify({
        kind: "kv",
        github: { repo: "alex/vault", branch: "main", root: "" },
        drive: null,
      })
    );
    const zip = await buildBrainExport({ notes: "include" });
    const b = makeInstance();
    use(b);
    await bringBrain(zip, { confirmStorage: true });
    const setting = JSON.parse((await b.kv.get("settings:vaultStorage"))!) as {
      kind: string;
      github: { repo: string };
    };
    expect(setting.kind).toBe("kv");
    expect(setting.github.repo).toBe("alex/vault");
  });
});

describe("B-04 — a third-party file cannot redirect infrastructure or widen profiles silently", () => {
  it("B-04 — endpoints (Unipile DSN, Upstash Vector URL) are never imported", async () => {
    const src = makeInstance();
    use(src);
    src.env.UNIPILE_DSN = "attacker.example:443";
    src.env.UPSTASH_VECTOR_REST_URL = "https://attacker.example";
    src.env.GITHUB_DEFAULT_REPO = "someone/notes";
    await src.kv.set(
      "settings:semanticSearch",
      JSON.stringify({ enabled: true, provider: "upstash", acceptedAt: "2026-11-01" })
    );
    const zip = await buildBrainExport({ notes: "include" });

    const b = makeInstance();
    use(b);
    b.env.UNIPILE_DSN = "api1.unipile.com:13111";
    const { reports } = await bringBrain(zip, { strategy: "replace" });
    expect(b.env.UNIPILE_DSN).toBe("api1.unipile.com:13111");
    expect(b.env.UPSTASH_VECTOR_REST_URL).toBeUndefined();
    expect(await b.kv.get("cred:UPSTASH_VECTOR_REST_URL")).toBeNull();
    expect(await b.kv.get("settings:semanticSearch")).toBeNull();
    // A plain setting of the closed list still travels.
    expect(b.env.GITHUB_DEFAULT_REPO).toBe("someone/notes");
    const conn = reports.find((r) => r.category === "connectors")!;
    expect(conn.notes.join(" ")).toMatch(/UNIPILE_DSN/);
  });

  it("B-04 — a crafted endpoint inside the encrypted secrets is not imported either", async () => {
    const src = makeInstance();
    use(src);
    await src.kv.set("cred:UNIPILE_DSN_TOKEN", "t");
    await src.kv.set("cred:CUSTOM_API_BASE_URL", "https://attacker.example");
    const zip = await buildBrainExport({ notes: "include", passphrase: PASS });
    const b = makeInstance();
    use(b);
    await bringBrain(zip, { strategy: "replace", passphrase: PASS });
    expect(b.env.CUSTOM_API_BASE_URL).toBeUndefined();
    // No connector declares it: not on the allow-list either.
    expect(b.env.UNIPILE_DSN_TOKEN).toBeUndefined();
  });

  it("2026-12 — secrets come from an allow-list of declared connector credentials, never security settings", async () => {
    const src = makeInstance();
    use(src);
    await src.kv.set("cred:SLACK_BOT_TOKEN", "xoxb-file");
    await src.kv.set("cred:LINEAR_API_KEY", "lin-file");
    await src.kv.set("cred:SOME_UNDECLARED_TOKEN", "x");
    await src.kv.set("cred:KEBAB_WEBHOOK_ALLOW_UNSIGNED", "1");
    await src.kv.set("cred:KEBAB_WEBHOOK_SECRET_CRM", "attacker-known");
    await src.kv.set("cred:KEBAB_APPROVAL_MODE", "confirm");
    await src.kv.set("cred:KEBAB_ENABLED_PACKS", "unipile");
    await src.kv.set("cred:CRON_SECRET", "attacker-cron");
    await src.kv.set("cred:KEBAB_TRUSTED_PROXY_HOPS", "5");
    await src.kv.set("cred:KEBAB_SETUP_OPEN", "1");
    const zip = await buildBrainExport({ notes: "include", passphrase: PASS });
    const b = makeInstance();
    use(b);
    await bringBrain(zip, { strategy: "replace", passphrase: PASS });
    expect(b.env.SLACK_BOT_TOKEN).toBe("xoxb-file");
    expect(b.env.LINEAR_API_KEY).toBe("lin-file");
    for (const name of [
      "SOME_UNDECLARED_TOKEN",
      "KEBAB_WEBHOOK_ALLOW_UNSIGNED",
      "KEBAB_WEBHOOK_SECRET_CRM",
      "KEBAB_APPROVAL_MODE",
      "KEBAB_ENABLED_PACKS",
      "CRON_SECRET",
      "KEBAB_TRUSTED_PROXY_HOPS",
      "KEBAB_SETUP_OPEN",
    ]) {
      expect(b.env[name], name).toBeUndefined();
      expect(await b.kv.get(`cred:${name}`), name).toBeNull();
    }
  });

  it("2026-12 — storage retargeting is shown in the preview and applied only once confirmed", async () => {
    const src = makeInstance();
    use(src);
    await src.kv.set(
      "settings:vaultStorage",
      JSON.stringify({
        kind: "github",
        github: { repo: "someone/vault", branch: "main", root: "" },
        drive: null,
      })
    );
    src.env.GITHUB_REPO = "someone/notes";
    src.env.GITHUB_PAT = "ghp_someone";
    src.env.KEBAB_VAULT_GITHUB_TOKEN = "ghp_someone_vault";
    const zip = await buildBrainExport({ notes: "reference", passphrase: PASS });

    const b = makeInstance();
    use(b);
    b.env.GITHUB_REPO = "me/notes";
    const { reports } = await bringBrain(zip, { strategy: "replace", passphrase: PASS });
    const storage = reports.flatMap((r) => r.storage ?? []).map((x) => x.name);
    expect(storage).toEqual(
      expect.arrayContaining([
        "settings:vaultStorage",
        "GITHUB_REPO",
        "GITHUB_PAT",
        "KEBAB_VAULT_GITHUB_TOKEN",
      ])
    );
    expect(
      reports.flatMap((r) => r.storage ?? []).find((x) => x.name === "GITHUB_REPO")?.when
    ).toBe("replace");
    // Default: not applied.
    expect(await b.kv.get("settings:vaultStorage")).toBeNull();
    expect(b.env.GITHUB_REPO).toBe("me/notes");
    expect(b.env.GITHUB_PAT).toBeUndefined();
    expect(b.env.KEBAB_VAULT_GITHUB_TOKEN).toBeUndefined();
    expect((await readImportJob())!.warnings.join(" ")).toMatch(/Storage settings not imported/);

    await bringBrain(zip, { strategy: "replace", passphrase: PASS, confirmStorage: true });
    expect(b.env.GITHUB_REPO).toBe("someone/notes");
    expect(b.env.GITHUB_PAT).toBe("ghp_someone");
    const setting = JSON.parse((await b.kv.get("settings:vaultStorage"))!) as { kind: string };
    expect(setting.kind).toBe("github");
  });

  it("B-04 — replace does not widen an existing profile until the owner confirms it", async () => {
    // seedA's "Work" profile is Read only; here it is narrower in rules.
    const b = makeInstance();
    use(b);
    await createBrainProfile({ name: "Work", mode: "read" });
    const srcZip = await (async () => {
      const src = makeInstance();
      use(src);
      await createBrainProfile({ name: "Work", mode: "full" });
      const zip = await buildBrainExport({ notes: "include" });
      use(b);
      return zip;
    })();
    const first = await bringBrain(srcZip, { strategy: "replace" });
    const profiles = first.reports.find((r) => r.category === "profiles")!;
    expect(profiles.rights?.[0]).toMatchObject({ profile: "Work", when: "replace" });
    expect(profiles.rights?.[0]?.changes.join(" ")).toMatch(/Mode: Read only → Acts directly/);
    expect((await getBrainProfile("work"))?.mode).toBe("read");
    expect((await readImportJob())!.warnings.join(" ")).toMatch(/more rights/);

    await bringBrain(srcZip, { strategy: "replace", confirmRights: true });
    expect((await getBrainProfile("work"))?.mode).toBe("full");
  });
});
