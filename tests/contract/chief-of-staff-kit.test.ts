/**
 * COS-03 (personal brain spec §8, lot E) — the chief-of-staff runtime
 * template in docs/examples/chief-of-staff/ ships no secret, takes its MCP
 * credentials from environment variables only, and fixes its permissions
 * for `--permission-mode dontAsk` (nothing can wait for a click).
 *
 * The image build and shellcheck run in CI (`chief-of-staff-image` job).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const KIT = join(ROOT, "docs", "examples", "chief-of-staff");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const FILES = walk(KIT);
const read = (rel: string) => readFileSync(join(KIT, rel), "utf8");

/** Shapes of real credentials. A match anywhere in the kit fails the test. */
const SECRET_PATTERNS: [string, RegExp][] = [
  ["Anthropic key", /sk-ant-[A-Za-z0-9_-]{8,}/],
  ["sk- key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["Doggybrain managed token", /\bkbm_[A-Za-z0-9]{8,}/],
  ["Claude Code OAuth token", /sk-ant-oat[0-9]{2}-/],
  ["GitHub token", /\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Telegram bot token", /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ["32+ hex characters", /\b[0-9a-fA-F]{32,}\b/],
  // 40+ token characters mixing letters and digits (a table rule is not one).
  [
    "long base64-like string",
    /(?=[A-Za-z0-9+_-]{0,39}\d)(?=[A-Za-z0-9+_-]{0,39}[A-Za-z])[A-Za-z0-9+_-]{40,}={0,2}/,
  ],
  ["literal bearer value", /Bearer\s+(?!\$\{|%s|<)[A-Za-z0-9._~+/-]{12,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** Variables the kit reads; the README lists each one, without a value. */
const VARIABLES = [
  "KEBAB_MCP_URL",
  "KEBAB_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ALLOWED_USER_ID",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "TZ",
  "CLAUDE_MODEL",
  "SECOND_MCP_URL",
  "SECOND_MCP_TOKEN",
];

describe("COS-03 — chief-of-staff kit", () => {
  it("COS-03 — ships every file of the template", () => {
    const names = FILES.map((f) => relative(KIT, f)).sort();
    for (const f of [
      "Dockerfile",
      "start.sh",
      "crontab",
      "scripts/brief.sh",
      ".mcp.json",
      ".claude/settings.json",
      "CLAUDE.template.md",
      "README.md",
    ]) {
      expect(names).toContain(f);
    }
    // The repository ignores every CLAUDE.md: the template must not be one.
    expect(names.filter((n) => /(^|\/)CLAUDE\.md$/.test(n))).toEqual([]);
  });

  it.each(FILES.map((f) => [relative(KIT, f), f]))(
    "COS-03 — %s holds no secret-looking value",
    (_name, file) => {
      const text = readFileSync(file, "utf8");
      for (const [label, re] of SECRET_PATTERNS) {
        expect(re.test(text), `${label} in ${_name}: ${text.match(re)?.[0]}`).toBe(false);
      }
    }
  );

  it("COS-03 — .mcp.json only references environment variables", () => {
    for (const rel of [".mcp.json", "mcp.second-server.json"]) {
      const json = JSON.parse(read(rel)) as {
        mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }>;
      };
      const servers = Object.entries(json.mcpServers);
      expect(servers.length).toBe(1);
      for (const [, server] of servers) {
        expect(server.type).toBe("http");
        expect(server.url).toMatch(/^\$\{[A-Z][A-Z0-9_]*\}$/);
        for (const value of Object.values(server.headers ?? {})) {
          expect(value).toMatch(/^Bearer \$\{[A-Z][A-Z0-9_]*\}$/);
        }
      }
    }
    const kebab = JSON.parse(read(".mcp.json")).mcpServers.kebab;
    expect(kebab.url).toBe("${KEBAB_MCP_URL}");
    expect(kebab.headers.Authorization).toBe("Bearer ${KEBAB_TOKEN}");
  });

  it("COS-03 — settings.json: dontAsk with scoped allow rules and the expected denials", () => {
    const settings = JSON.parse(read(".claude/settings.json")) as {
      permissions: { defaultMode: string; allow: string[]; deny: string[] };
    };
    const { defaultMode, allow, deny } = settings.permissions;
    expect(defaultMode).toBe("dontAsk");
    expect(allow).toContain("mcp__kebab__*");
    for (const rule of allow) {
      // Every allow is a Doggybrain/channel MCP tool or a path under /data/cos.
      expect(rule, rule).toMatch(
        /^(mcp__kebab__\*|mcp__plugin_telegram_telegram__\*|Read\(\/\/data\/cos\/\*\*\)|Edit\(\/\/data\/cos\/[a-z]+\/\*\*\))$/
      );
    }
    // No broad tool, no shell, no web, no second-server wildcard.
    expect(
      allow.some(
        (r) => /^(Bash|WebFetch|WebSearch|Edit|Read|\*)/.test(r) && !r.includes("//data/cos")
      )
    ).toBe(false);
    expect(allow.some((r) => r.startsWith("mcp__second"))).toBe(false);
    for (const rule of [
      "Bash",
      "WebFetch",
      "WebSearch",
      "Read(//data/home/**)",
      "Read(//run/**)",
      "Read(//proc/**)",
      "Read(**/.env)",
      "Read(**/.credentials.json)",
      "Edit(//data/cos/.claude/**)",
      "Edit(//data/cos/.mcp.json)",
      "Edit(//data/cos/CLAUDE.md)",
    ]) {
      expect(deny, rule).toContain(rule);
    }
    // Claude Code only matches file rules written as Read(...) / Edit(...).
    expect([...allow, ...deny].filter((r) => r.startsWith("Write("))).toEqual([]);
  });

  it("COS-03 — start.sh prepares /data, builds CLAUDE.md from the projection and runs dontAsk in tmux", () => {
    const sh = read("start.sh");
    expect(sh).toMatch(/export HOME="\$DATA\/home"/);
    expect(sh).toContain("/api/projections/claude-md");
    expect(sh).toContain("CLAUDE.template.md");
    expect(sh).toContain("{{KEBAB_PROJECTION}}");
    expect(sh).toMatch(/tmux new-session -d -s "\$SESSION"/);
    expect(sh).toContain("--channels plugin:telegram@claude-plugins-official");
    expect(sh).toContain("--permission-mode dontAsk");
    expect(sh).toMatch(/^cron$/m);
    // Tokens never on a command line: curl reads them from a config on stdin.
    expect(sh).not.toMatch(/curl[^\n]*Bearer/);
    expect(read("CLAUDE.template.md").split("{{KEBAB_PROJECTION}}")).toHaveLength(2);
  });

  it("COS-03 — brief.sh runs one ritual with claude -p and sends it to the allowed Telegram user", () => {
    const sh = read("scripts/brief.sh");
    expect(sh).toMatch(/claude -p "\$prompt" --permission-mode dontAsk/);
    expect(sh).toContain("chief-of-staff-brief");
    expect(sh).toContain("chief-of-staff-review");
    expect(sh).toContain("api.telegram.org/bot");
    expect(sh).toContain("chat_id=$TELEGRAM_ALLOWED_USER_ID");
    expect(sh).not.toMatch(/curl[^\n]*TELEGRAM_BOT_TOKEN/);
  });

  it("COS-03 — crontab: brief 09:00 daily, review Monday 09:30", () => {
    const lines = read("crontab")
      .split("\n")
      .filter((l) => /^\d/.test(l))
      .map((l) => l.trim().split(/\s+/));
    expect(lines.map((l) => l.slice(0, 5).join(" "))).toEqual(["0 9 * * *", "30 9 * * 1"]);
    expect(lines.map((l) => l.slice(5, 7).join(" "))).toEqual([
      "/opt/cos/scripts/brief.sh brief",
      "/opt/cos/scripts/brief.sh review",
    ]);
  });

  it("COS-03 — Dockerfile pins Claude Code 2.1.331 or later, with Bun, tmux and cron, and no secret", () => {
    const df = read("Dockerfile");
    const version = df.match(/ARG CLAUDE_CODE_VERSION=(\d+)\.(\d+)\.(\d+)/);
    expect(version).not.toBeNull();
    const [maj, min, patch] = version!.slice(1).map(Number) as [number, number, number];
    expect(maj * 1e6 + min * 1e3 + patch).toBeGreaterThanOrEqual(2 * 1e6 + 1 * 1e3 + 331);
    expect(df).toMatch(/ARG BUN_VERSION=\d+\.\d+\.\d+/);
    expect(df).toMatch(/\btmux\b/);
    expect(df).toMatch(/\bcron\b/);
    // No credential baked in, no VOLUME (some hosts, Railway among them, refuse it).
    for (const v of VARIABLES.filter((n) => /TOKEN|KEY/.test(n))) expect(df).not.toContain(v);
    expect(df).not.toMatch(/^VOLUME/m);
  });

  it("COS-03 — README lists every variable, without a value, and both ways to authenticate", () => {
    const readme = read("README.md");
    for (const v of VARIABLES) expect(readme, v).toMatch(new RegExp(`\\| \`${v}\`\\s+\\|`));
    expect(readme).toContain("claude setup-token");
    expect(readme).toContain("ANTHROPIC_API_KEY");
    expect(readme).toMatch(/ordinary, individual usage/);
    expect(readme).toContain("/telegram:access pair <code>");
    expect(readme).toContain("/telegram:access policy allowlist");
  });

  it("COS-03 — the CI builds the image and runs shellcheck", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    const job = ci.split(/^ {2}chief-of-staff-image:\s*$/m)[1] ?? "";
    expect(job).toContain("docker build");
    expect(job).toContain("docs/examples/chief-of-staff");
    expect(job).toContain("shellcheck");
  });
});
