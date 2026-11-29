# ADR 0003 — Kebab as the skills hub: Agent Skills format, served over MCP, relayed natively

- **Status:** Accepted
- **Date:** 2026-11-11
- **Deciders:** Yassine (Founder)
- **Scope:** `src/connectors/skills/` (v0.23) — see [spec](../specs/skills-library-v2.md)

## Context

The operator runs several AI clients (two Claude accounts, ChatGPT, Codex / Claude Code, Cadens) and wants one skills library instead of per-client copies. State of the art (Nov 2026):

- `SKILL.md` (Agent Skills) is the de-facto cross-vendor format (~40 clients, ChatGPT included).
- MCP SEP-2640 (skills over MCP, resource binding) is final, but no Claude product implements the client side and ChatGPT only partially.
- claude.ai and ChatGPT accept skills only by manual upload; no programmatic API for personal accounts. Community sync tools (skillshare, git + symlinks) cover file-based agents only.

Kebab's v1 skills were flat prompt templates, each exposed as its own `skill_<id>` tool — not the standard format, and tool-list bloat at scale.

## Options

| Option | Reach today | Native auto-trigger | Sync burden | Verdict |
|---|---|---|---|---|
| Copy skills into every client | all | ✅ | high, manual for claude.ai / ChatGPT | status quo, what we leave |
| Pure SEP-2640 | future clients only | ✅ (when shipped) | none | too early alone |
| Tool-based loading over MCP (`skills_list` / `skill_load`) | every MCP client | ⚠️ model must decide to load | none | **base layer** |
| + Relay skills (native stub → `skill_load`) | claude.ai, ChatGPT, Desktop | ✅ | install once | **for high-value skills** |
| + Bundle pull for folder agents | Claude Code, Codex | ✅ | one-liner / cron | **for coding agents** |
| Git repo as storage backend | — | — | — | deferred: zip/SKILL.md export keeps it git-committable without coupling Kebab to a repo |

## Decision

Store skills in Kebab in the Agent Skills shape (SKILL.md body + bundled text files + tags), and distribute through four channels: MCP on-demand tools, relay skills, an authenticated bundle endpoint, and SEP-2640-style `skill://` resources for forward compatibility. Per-token tag scopes replace "one client account per use case".

## Consequences

- One edit propagates instantly to every client using channels A, B and D; channel C needs a pull.
- Existing skills are untouched (`exposeAsTool` defaults to true for them); new skills stop adding tools.
- Scripts are served, not executed by Kebab; clients with code execution run them.
- When Claude / ChatGPT ship SEP-2640 client support, channel D works without changes and relay skills become optional. _(Wrong as written: see the amendment below.)_

## Amendment — 2026-11-29: the native channel (lot D, SKX-01 to SKX-07)

Scope: `src/connectors/skills/lib/native.ts`, `src/core/protocol-generation.ts` — spec: `docs/specs/personal-brain-cdc.md`, lot D.

### What changed since this ADR

- SEP-2640 is Final, and the extension it defines, `io.modelcontextprotocol/skills`, is in **beta**. The text that binds is the [ext-skills beta specification](https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx), not the frozen SEP.
- Clients implement it: Claude (web) in public beta, Claude Code in public beta since v2.1.331 (only against a server of the 2026-07-28 protocol generation), VS Code GitHub Copilot. ChatGPT's partial support was rolled back in November 2026. Cursor and Claude Desktop are not in the official client matrix.
- The August 2026 revision of the SEP replaced the `skill://index.json` catalogue with two methods, `skills/list` and `skills/get`. Serving `skill://` through `resources/*` alone, which is what channel D did, is therefore **not** the extension: a conforming host that does not see the extension declared treats those resources as ordinary resources, and a server that declares it must implement both methods. Channel D did not "work without changes".

### Decision

Channel D becomes the **native channel**: Kebab declares the extension and implements it.

1. **Only for the 2026-07-28 generation.** The transport classifies each request with the SDK's own classifier and calls a new manifest hook, `registerExtensions`, for 2026 requests only. The 2025 `initialize` result is byte-identical to before, and a 2025 client keeps the `skill://` resources it had (same URIs, names and bytes).
2. **Low-level handlers, not the SDK's `SkillsExtension.attach()`.** Kebab already owns `resources/list` and `resources/read` for every connector (`src/core/resources.ts`). `attach()` registers a resource template on top and validates a catalogue it owns; Kebab's catalogue is per token and per request. So `skills/list`, `skills/get` and `resources/directory/read` are registered next to the existing handlers, and entries are built with the SDK's `skillEntry()`, which parses the frontmatter and computes digests the way hosts verify them.
3. **Digests on the bytes served.** `SKILL.md` is generated and bundled files are read from the store at request time, so an entry is computed from exactly what `resources/read` returns. A remote skill is refreshed when read: it is published with `resources: "dynamic"`.
4. **A conforming `SKILL.md` for the 2026 generation.** Agent Skills defines frontmatter `metadata` as a map of strings to strings; Kebab's `SKILL.md` writes tags as a YAML list, which strict hosts reject. The 2026 generation gets the same file with tags as one comma-separated string (the importer reads both). The 2025 generation, the bundle and the exports keep the list form.
5. **Names.** The last URI segment must equal the frontmatter `name`, which must follow the Agent Skills naming rules. Kebab ids are `[a-z0-9_]`, so a few map to an invalid name (`a__b` → `a--b`). Those skills are not served natively; they stay available through the tools and are marked in the Skills tab.
6. **Per-token tag scopes apply** to every method. An unknown URI and an out-of-scope one both answer `-32602`, with the same message shape. `resources/read` of a skill file that is not served also answers `-32602` (it answered `-32603`).
7. **Conformance in CI.** `scripts/skills-conformance.mjs` runs the pinned official suite (`@modelcontextprotocol/conformance`) against a real server holding a skill with bundled files, and fails if a check is skipped or fails.

### Consequences

- Claude (web), Claude Code and VS Code list and load Kebab's skills natively, with no relay to install and no bundle to pull.
- The other three channels stay, unchanged: the tools `skills_list` / `skill_load` / `skill_read_file` (every MCP client), the relay skills (clients without native skills, and ChatGPT while its support is rolled back) and the bundle endpoint (folder agents).
- A native load (`resources/read` of a `SKILL.md`) counts in the per-skill usage counters, and the Skills tab shows when each skill was last used.
- The extension is beta. A breaking revision of the beta page means updating `native.ts` and the pinned conformance version together.
- Whether Claude (web) and Claude Code actually load the skills cannot be observed from CI; it is part of the acceptance run of lot E (T10).
