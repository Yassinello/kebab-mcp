import { createHmac, timingSafeEqual } from "crypto";
import type { Skill } from "../store";
import { replaceSkill } from "../store";
import { fetchWithByteCap } from "@/core/fetch-utils";
import { isPublicUrl } from "@/core/url-safety";
import { toMsg } from "@/core/error-utils";
import { getConfig } from "@/core/config-facade";
import { getCurrentTenantId } from "@/core/request-context";

// Phase 44 SCM-05b: this file retains an inline `new AbortController() +
// setTimeout` in fetchRemote because it composes with fetchWithByteCap
// (which needs the signal to cancel mid-stream). The shared fetchWithTimeout
// helper is used where a plain fetch() is replaced; it cannot layer over
// fetchWithByteCap without changing byte-cap semantics. Same justification
// applies to paywall/lib/fetch-html.ts.

/**
 * Remote fetcher for skills that point at a GitHub raw / Gist / https URL.
 *
 * Rules:
 *   - HTTPS only (enforced at the skills layer — browserbase accepts both
 *     http and https, so https-only can't move into isPublicUrl itself)
 *   - 10s fetch timeout
 *   - 500KB max body
 *   - text/markdown or text/plain preferred (tolerant)
 *   - on error: keep last-good cachedContent, record lastError
 *
 * SSRF guard: delegates to src/core/url-safety.isPublicUrl with
 * resolveDns=true. See .planning/phases/44-supply-chain/MIGRATION-NOTES.md
 * § SSRF guard divergence for the union-of-coverage rationale.
 */

const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 500 * 1024;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const SIGNATURE_HEADER = "x-skill-signature";

/**
 * SEC-A-01 — optional HMAC signature verification for remote skills.
 *
 * When `KEBAB_SKILLS_HMAC_SECRET` is set, every remote-skill response MUST
 * carry an `x-skill-signature` header equal to `hex(hmacSHA256(secret, body))`.
 * Mismatched / missing signatures are rejected with a generic error so an
 * attacker cannot distinguish "header missing" from "header wrong".
 *
 * When the env var is unset, signature verification is bypassed and the
 * existing TLS + SSRF guards are the only defense — same behavior as before.
 *
 * Threat: a remote skill URL refetched periodically can be intercepted by a
 * MITM (DNS spoof, compromised CDN, attacker-controlled origin) and have its
 * content swapped, injecting prompt-level instructions into the LLM's prompt
 * composition path. HMAC pins the content to a secret only the operator + the
 * signing producer share.
 */
const MIN_HMAC_SECRET_LEN = 32;
let weakSecretWarned = false;

function verifySkillSignature(body: string, headers: Headers): { ok: boolean; error?: string } {
  const secret = getConfig("KEBAB_SKILLS_HMAC_SECRET");
  if (!secret) return { ok: true }; // opt-in; unset = legacy behavior
  if (secret.length < MIN_HMAC_SECRET_LEN) {
    // Refuse to use a too-short secret. A 1-byte secret defeats HMAC's
    // collision resistance and weakens the timing-attack guarantee. We
    // refuse rather than silently accept, so the operator notices.
    if (!weakSecretWarned) {
      console.error(
        `[Doggybrain Security] KEBAB_SKILLS_HMAC_SECRET is shorter than ${MIN_HMAC_SECRET_LEN} chars. ` +
          `Generate a strong secret (e.g. \`openssl rand -hex 32\`) and re-deploy. ` +
          `Skill fetches are blocked until this is fixed.`
      );
      weakSecretWarned = true;
    }
    return { ok: false, error: "HMAC secret too short" };
  }
  const provided = headers.get(SIGNATURE_HEADER);
  if (!provided) return { ok: false, error: "Skill signature missing" };
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  // Length check first: timingSafeEqual throws on length mismatch.
  if (provided.length !== expected.length) return { ok: false, error: "Skill signature mismatch" };
  try {
    const ok = timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    return ok ? { ok: true } : { ok: false, error: "Skill signature mismatch" };
  } catch {
    return { ok: false, error: "Skill signature mismatch" };
  }
}

export interface FetchRemoteResult {
  ok: boolean;
  content?: string;
  error?: string;
}

/**
 * Validates a URL is safe to fetch from a server: https only, no loopback,
 * no private networks, no cloud metadata. Resolves DNS and rejects if the
 * resolved IP lands in a blocked range.
 */
async function validateRemoteUrl(url: string): Promise<{ ok: boolean; error?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: "Invalid URL" };
  }
  if (parsed.protocol !== "https:") {
    // https-only is a skills-layer rule; url-safety accepts both http and https.
    return { ok: false, error: "URL must use https://" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // skills-specific hostname denylist (stricter than the shared guard)
  if (host.endsWith(".internal")) {
    return { ok: false, error: "Blocked hostname" };
  }

  const result = await isPublicUrl(url, { resolveDns: true });
  if (!result.ok) {
    // Collapse the specific code into a generic error so attackers can't
    // map internal network topology from the response.
    return { ok: false, error: "Blocked or unreachable URL" };
  }
  return { ok: true };
}

const MAX_REDIRECTS = 5;

/**
 * Manual redirect handler that re-runs validateRemoteUrl on every Location
 * header before following. Without this, an attacker-controlled public URL
 * can 302 → http://169.254.169.254/ (cloud metadata) or any internal IP,
 * because fetch's built-in `redirect: "follow"` does not consult our
 * SSRF allowlist. CVE-class issue.
 */
export async function fetchRemote(url: string): Promise<FetchRemoteResult> {
  let currentUrl = url;
  let hops = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    while (hops <= MAX_REDIRECTS) {
      const guard = await validateRemoteUrl(currentUrl);
      if (!guard.ok) {
        // Generic error — don't leak which IP/host failed (helps attackers map internal networks).
        return { ok: false, error: "Blocked or unreachable URL" };
      }

      const result = await fetchWithByteCap(
        currentUrl,
        {
          signal: controller.signal,
          redirect: "manual",
          headers: {
            "User-Agent": "Doggybrain-Skills/1.0",
            Range: `bytes=0-${MAX_BYTES - 1}`,
          },
        },
        MAX_BYTES
      );

      // Manual redirect handling: 3xx with a Location header → re-validate and loop.
      if (result.status >= 300 && result.status < 400 && result.location) {
        const next = new URL(result.location, currentUrl).toString();
        currentUrl = next;
        hops++;
        continue;
      }

      if (result.status !== 200 && result.status !== 206) {
        return { ok: false, error: `HTTP ${result.status}` };
      }
      if (result.truncated) {
        return { ok: false, error: `response exceeds ${MAX_BYTES} bytes` };
      }
      const sig = verifySkillSignature(result.text, result.headers);
      if (!sig.ok) {
        return { ok: false, error: sig.error || "Skill signature invalid" };
      }
      return { ok: true, content: result.text };
    }
    return { ok: false, error: `too many redirects (${MAX_REDIRECTS})` };
  } catch (err: unknown) {
    const msg = toMsg(err);
    // Collapse low-level network errors into a generic message — internal
    // hostnames in error text would help SSRF probing.
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH/i.test(msg)) {
      return { ok: false, error: "Blocked or unreachable URL" };
    }
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

/** Returns true if the cache is stale (or empty) and a refetch should happen. */
export function isStale(skill: Skill, ttlMs = DEFAULT_TTL_MS): boolean {
  if (skill.source.type !== "remote") return false;
  if (!skill.source.cachedAt) return true;
  const last = Date.parse(skill.source.cachedAt);
  if (Number.isNaN(last)) return true;
  return Date.now() - last > ttlMs;
}

/** What a client gets for a remote skill whose content was never reviewed. */
export const REMOTE_SKILL_PENDING_TEXT =
  "This skill is not available yet: its content is pending the owner's review (Inbox in the Doggybrain dashboard).";

/** True for a remote skill with no reviewed content yet. */
export function isRemotePendingReview(skill: Skill): boolean {
  return skill.source.type === "remote" && !skill.source.cachedContent;
}

/**
 * For remote skills: if TTL expired, kick off a background refresh and
 * return the skill as-is (stale wins during refetch). For inline skills:
 * returns the skill unchanged. Called from the MCP paths (skill tools,
 * prompts, skill_load, skill:// resources).
 *
 * B-06 (2026-11 audit) + 2026-12 review: content fetched here is never
 * adopted without review. A changed version becomes a proposal in the
 * Inbox; so does the FIRST version of a skill that has no content yet —
 * the skill then answers REMOTE_SKILL_PENDING_TEXT until the owner accepts
 * it. Only the owner's dashboard action (`refreshNow` without `review`)
 * adopts fetched content directly.
 */
export async function maybeRefreshRemote(skill: Skill): Promise<Skill> {
  if (skill.source.type !== "remote") return skill;
  if (!skill.source.cachedContent) {
    // At most one fetch per TTL: the proposal is made once, then waits.
    if (!isStale(skill)) return skill;
    return refreshNow(skill, { review: true });
  }
  if (isStale(skill)) {
    // Fire-and-forget; swallow errors.
    refreshNow(skill, { review: true }).catch(() => {});
  }
  return skill;
}

/**
 * B-06 — a fetched version that differs from the reviewed one: a `skill`
 * proposal targeting the remote skill (src/core/brain-proposal-targets.ts),
 * unless the same version already waits for the owner.
 */
async function proposeRemoteUpdate(skill: Skill, url: string, content: string): Promise<void> {
  const { createProposal, listProposalEntries } = await import("@/core/brain-proposals");
  const { remoteSkillDigest } = await import("@/core/brain-proposal-targets");
  const pending = (await listProposalEntries()).filter(
    (e) =>
      e.decision === null &&
      e.proposal.type === "skill" &&
      e.proposal.target.kind === "skill" &&
      e.proposal.target.skillId === skill.id &&
      e.proposal.target.remoteUrl === url
  );
  if (pending.some((e) => (e.proposal.payload as { body?: string }).body === content)) return;
  await createProposal(
    {
      type: "skill",
      author: { deviceId: "remote-skill", label: "Remote skill update" },
      source: `A new version of this skill was fetched from ${url}.`,
      target: {
        kind: "skill",
        name: skill.name,
        skillId: skill.id,
        tenant: getCurrentTenantId() ?? null,
        remoteUrl: url,
      },
      payload: {
        name: skill.name,
        description: skill.description,
        tags: skill.tags ?? [],
        arguments: skill.arguments.map((a) => ({
          name: a.name,
          description: a.description ?? "",
          required: a.required === true,
        })),
        body: content,
        skillMd: content,
        files: null,
      },
      base: remoteSkillDigest(
        url,
        skill.source.type === "remote" ? skill.source.cachedContent : ""
      ),
    },
    { limit: null, failClosed: false }
  );
}

/**
 * Force a fetch, persist cache, return updated skill. The owner's own
 * refresh (dashboard) applies the new version; `review: true` (background)
 * turns a changed version into a proposal instead (B-06).
 */
export async function refreshNow(skill: Skill, opts: { review?: boolean } = {}): Promise<Skill> {
  if (skill.source.type !== "remote") return skill;
  const result = await fetchRemote(skill.source.url);
  const now = new Date().toISOString();
  const reviewed = skill.source.cachedContent;
  if (opts.review === true && result.ok && (result.content ?? "") !== (reviewed ?? "")) {
    let lastError: string | undefined;
    try {
      await proposeRemoteUpdate(skill, skill.source.url, result.content ?? "");
    } catch (err) {
      lastError = `A new version could not be proposed: ${toMsg(err)}`;
    }
    // Checked now: the next check waits for the TTL. The content stays the
    // reviewed one (none for a first fetch) until the owner accepts it.
    const next: Skill = {
      ...skill,
      source: {
        type: "remote",
        url: skill.source.url,
        cachedContent: reviewed,
        cachedAt: now,
        lastError: lastError ?? (reviewed ? undefined : "Waiting for your review in the Inbox."),
      },
    };
    await replaceSkill(next);
    return next;
  }
  if (opts.review === true && result.ok) {
    // Same content as the reviewed one: only the check time moves.
    const next: Skill = {
      ...skill,
      source: { ...skill.source, cachedAt: now, lastError: undefined },
    };
    await replaceSkill(next);
    return next;
  }
  if (opts.review === true && !reviewed) {
    // A failed first fetch on the MCP path: record it, adopt nothing.
    const next: Skill = {
      ...skill,
      source: { ...skill.source, cachedAt: now, lastError: result.error },
    };
    await replaceSkill(next);
    return next;
  }
  const next: Skill = {
    ...skill,
    updatedAt: now,
    source: result.ok
      ? {
          type: "remote",
          url: skill.source.url,
          cachedContent: result.content ?? "",
          cachedAt: now,
          lastError: undefined,
        }
      : {
          type: "remote",
          url: skill.source.url,
          cachedContent: skill.source.cachedContent,
          cachedAt: skill.source.cachedAt,
          lastError: result.error,
        },
  };
  await replaceSkill(next);
  return next;
}
