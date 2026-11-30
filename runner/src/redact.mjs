// Secret redaction for everything that reaches the log buffer or the page.
//
// Two layers:
//   1. exact values registered at run time (the admin password, the bot
//      token, a login code the owner pasted): replaced wherever they appear;
//   2. patterns for secrets we never registered (a token printed by a
//      subprocess, an OAuth URL, a Bearer header).

const PATTERNS = [
  // Telegram bot token: <bot id>:<35-ish chars>
  [/\b\d{5,16}:[A-Za-z0-9_-]{30,}\b/g, "[telegram-token]"],
  // Anthropic API keys and OAuth tokens (sk-ant-api03-…, sk-ant-oat01-…)
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "[anthropic-token]"],
  // Authorization headers
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  // KEY=value assignments of anything that looks like a secret
  [
    /\b([A-Z0-9_]*(TOKEN|SECRET|PASSWORD|API_KEY|APIKEY)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g,
    "$1=[redacted]",
  ],
  // JSON fields holding credentials
  [
    /("(?:accessToken|refreshToken|access_token|refresh_token|token|password|apiKey|api_key|code)"\s*:\s*)"[^"]*"/g,
    '$1"[redacted]"',
  ],
  // OAuth authorize URLs: the query carries state and PKCE challenge
  [/(\/oauth\/authorize)\?[^\s"'<>]+/g, "$1?[redacted]"],
  // code= / state= query parameters anywhere else
  [/\b(code|state|code_verifier)=[^&\s"'<>]+/g, "$1=[redacted]"],
  // A pasted Claude login code: <code>#<state>, both long base64url runs
  [/\b[A-Za-z0-9_-]{16,}#[A-Za-z0-9_-]{8,}\b/g, "[login-code]"],
];

export function createRedactor() {
  /** @type {Set<string>} */
  const secrets = new Set();

  return {
    /** Register an exact value to mask. Values shorter than 6 chars are ignored (too noisy). */
    addSecret(value) {
      if (typeof value === "string" && value.length >= 6) secrets.add(value);
    },
    /** @param {string} text */
    redact(text) {
      let out = String(text);
      // Longest first, so a secret that contains another is masked whole.
      for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
        out = out.split(s).join("[secret]");
      }
      for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
      return out;
    },
  };
}

// ANSI escape sequences (CSI, OSC, single-char escapes) from a PTY stream.
/* eslint-disable no-control-regex */
const ANSI_RE =
  /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>78DEHMNOc]/g;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

export function stripAnsi(text) {
  return String(text).replace(ANSI_RE, "").replace(CTRL_RE, "");
}
