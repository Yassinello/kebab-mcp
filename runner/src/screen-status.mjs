// What the channel session's screen says, reduced to a few known states.
//
// The session's terminal shows the conversation, so its output is never
// logged (finding C-03). The supervisor only looks for these fixed markers
// and logs the matching sentence, never the text around it.

import { stripAnsi } from "./redact.mjs";

/**
 * Ordered: the first match wins. `blocking` states mean the bot cannot
 * answer until the owner acts; a restart would not help.
 */
export const SCREEN_STATES = Object.freeze([
  {
    key: "policy",
    re: /waiting for your organi[sz]ation'?s policy/i,
    blocking: true,
    message:
      "Claude Code is waiting for your organization's policy for channels: this account cannot use Telegram yet.",
  },
  {
    key: "signed_out",
    re: /(please run \/login|not logged in|invalid api key|oauth token (has )?expired|authentication_error)/i,
    blocking: true,
    message: "Claude Code says it is signed out: reconnect Claude from the page.",
  },
  {
    key: "question",
    re: /(do you trust the files|trust this folder|enter to confirm|press enter to continue|yes, i accept)/i,
    blocking: true,
    message:
      "The session shows a question on screen and is waiting for an answer: the bot cannot answer.",
  },
  {
    key: "banner",
    re: /claude code/i,
    blocking: false,
    message: "The session is up (Claude Code banner shown).",
  },
]);

/** @returns {(typeof SCREEN_STATES)[number] | null} */
export function detectScreenState(text) {
  const clean = stripAnsi(String(text));
  for (const s of SCREEN_STATES) if (s.re.test(clean)) return s;
  return null;
}

/**
 * Tracks the session's screen without storing it: keeps the last few KB in
 * memory for matching, and reports each new state once. Only the start-up
 * screens are read (the first `windowMs`): later output is the conversation,
 * where the same words can appear in a message.
 * @param {(state: (typeof SCREEN_STATES)[number]) => void} onChange
 */
export function createScreenWatcher(onChange, { windowMs = 120_000, now = () => Date.now() } = {}) {
  const until = now() + windowMs;
  let tail = "";
  let current = null;
  return {
    write(chunk) {
      if (now() > until) {
        tail = "";
        return;
      }
      tail = (tail + String(chunk)).slice(-4096);
      const s = detectScreenState(tail);
      if (s && s.key !== current?.key) {
        // The banner is drawn first; a later blocking state replaces it, but
        // the banner never replaces a blocking state still on screen.
        if (current?.blocking && !s.blocking) return;
        current = s;
        onChange(s);
      }
    },
    state: () => current,
  };
}
