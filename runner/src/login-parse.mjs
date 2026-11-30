// Parsing of `claude auth login` output and validation of the pasted code.
//
// Observed with Claude Code 2.1.332 over plain pipes (no TTY), see
// docs/research/2026-11-runner-r0-findings.md:
//
//   stdout: Opening browser to sign in…
//           If the browser didn't open, visit:
//           https://claude.ai/oauth/authorize?<opaque>
//           Paste code here if prompted >
//   stdin:  <code>#<state>\n
//   stdout: Login successful.            exit 0
//   stderr: Couldn't log in: <reason>    exit 1
//   stderr: That doesn't look like the full code. Copy all of it,
//           including the # in the middle.   (code without '#': re-prompts)

import { stripAnsi } from "./redact.mjs";

/** Hosts a sign-in link may point to. Anything else is not shown as a link. */
export const ALLOWED_LOGIN_HOSTS = new Set([
  "claude.ai",
  "claude.com",
  "console.anthropic.com",
  "platform.claude.com",
]);

const URL_RE = /https:\/\/[^\s"'<>\x07\x1b]+/g;

/**
 * Return the first sign-in URL found in `text`, or null.
 * Only https URLs on an allowed host with an `/oauth/` path qualify.
 * @param {string} text
 */
export function extractLoginUrl(text) {
  const clean = stripAnsi(text);
  for (const m of clean.matchAll(URL_RE)) {
    const candidate = m[0].replace(/[.,;)\]]+$/, "");
    let u;
    try {
      u = new URL(candidate);
    } catch {
      continue;
    }
    if (u.protocol !== "https:") continue;
    if (!ALLOWED_LOGIN_HOSTS.has(u.hostname)) continue;
    if (!u.pathname.includes("/oauth/")) continue;
    return u.toString();
  }
  return null;
}

/** The CLI is waiting for the code on stdin. */
export function isCodePrompt(text) {
  return /Paste code here(?: if prompted)?\s*>/.test(stripAnsi(text));
}

/** The CLI rejected the shape of the code and is prompting again. */
export function isIncompleteCode(text) {
  return /doesn't look like the full code/i.test(stripAnsi(text));
}

export function isLoginSuccess(text) {
  return /\bLogin successful\b/.test(stripAnsi(text));
}

/** Returns the failure reason printed by the CLI, or null. */
export function loginFailureReason(text) {
  const m = /Couldn't log in:\s*([^\n]*)/.exec(stripAnsi(text));
  return m ? m[1].trim() || "unknown reason" : null;
}

/**
 * Validate the code the owner pasted. The CLI expects `<code>#<state>`
 * (base64url runs). Surrounding whitespace is trimmed; no control character
 * or newline can reach the subprocess stdin.
 * @param {unknown} raw
 * @returns {{ ok: true, code: string } | { ok: false, error: string }}
 */
export function validateLoginCode(raw) {
  if (typeof raw !== "string") return { ok: false, error: "No code was sent." };
  const code = raw.trim();
  if (code.length === 0) return { ok: false, error: "Paste the code shown after you signed in." };
  if (code.length > 1024) return { ok: false, error: "That code is too long." };
  if (!code.includes("#")) {
    return {
      ok: false,
      error: "That doesn't look like the full code: copy all of it, including the # in the middle.",
    };
  }
  // Printable ASCII without spaces. The observed codes are base64url; we stay
  // a little wider so a format change does not lock the owner out, while
  // still refusing newlines and control characters.
  if (!/^[\x21-\x7e]+$/.test(code) || code.startsWith("#") || code.endsWith("#")) {
    return { ok: false, error: "That code contains unexpected characters." };
  }
  return { ok: true, code };
}

/**
 * Parse `claude auth status --json`. Field names are those of Claude Code
 * 2.1.332 (`loggedIn`, `authMethod`, and for a claude.ai login `email`,
 * `orgName`, `subscriptionType`, `planTier`). Unknown output → not connected.
 * @param {string} stdout
 */
export function parseAuthStatus(stdout) {
  let j;
  try {
    j = JSON.parse(stdout);
  } catch {
    return { loggedIn: false, parsed: false };
  }
  if (!j || typeof j !== "object") return { loggedIn: false, parsed: false };
  const str = (v) => (typeof v === "string" && v.length > 0 ? v : null);
  return {
    parsed: true,
    loggedIn: j.loggedIn === true,
    authMethod: str(j.authMethod),
    apiProvider: str(j.apiProvider),
    email: str(j.email),
    orgName: str(j.orgName),
    subscriptionType: str(j.subscriptionType),
    planTier: str(j.planTier),
    apiKeySource: str(j.apiKeySource),
    loginExpiresAt: j.loginExpiresAt ?? null,
  };
}
