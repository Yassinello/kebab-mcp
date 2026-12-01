// "Connect Claude": drives `claude auth login --claudeai` over plain pipes.
//
// States: idle → starting → awaiting_code → submitting → success | failed.
// The sign-in URL is captured from the output and shown to the owner; the
// code the owner pastes is written to the subprocess stdin, once, and is
// registered with the redactor so it can never reach the log.

import { spawnWhitelisted } from "./commands.mjs";
import {
  extractLoginUrl,
  isCodePrompt,
  isIncompleteCode,
  isLoginSuccess,
  loginFailureReason,
  validateLoginCode,
} from "./login-parse.mjs";

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const SUBMIT_TIMEOUT_MS = 60 * 1000;

export function createClaudeLogin({ cfg, log, redactor, spawnImpl, onSuccess = () => {} }) {
  let state = { phase: "idle", url: null, error: null, startedAt: null };
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  let output = "";
  let timer = null;
  // Line-buffered, so a secret cut between two chunks is redacted whole.
  let logStream = log.stream("login");

  function finish(phase, error = null) {
    if (timer) clearTimeout(timer);
    timer = null;
    state = { ...state, phase, error, url: phase === "success" ? null : state.url };
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    child = null;
    if (phase === "success") onSuccess();
  }

  function onOutput(chunk) {
    const text = String(chunk);
    output = (output + text).slice(-20_000);
    logStream.write(text);
    if (!state.url) {
      const url = extractLoginUrl(output);
      if (url) state = { ...state, url };
    }
    if (state.phase === "starting" && state.url && isCodePrompt(output)) {
      state = { ...state, phase: "awaiting_code" };
    }
    if (state.phase === "submitting" && isIncompleteCode(text)) {
      // The CLI re-prompts; let the owner try again with the same process.
      state = {
        ...state,
        phase: "awaiting_code",
        error: "The code was incomplete. Paste all of it, including the #.",
      };
    }
  }

  return {
    state: () => ({ ...state }),

    start() {
      if (child) return { ok: true, already: true };
      output = "";
      logStream = log.stream("login");
      state = { phase: "starting", url: null, error: null, startedAt: Date.now() };
      try {
        child = spawnWhitelisted("login", cfg, spawnImpl ? { spawnImpl } : {});
      } catch (err) {
        finish(
          "failed",
          `Could not start Claude Code: ${redactor.redact(String(err?.message ?? err))}`
        );
        return { ok: false };
      }
      const me = child;
      me.stdout.on("data", onOutput);
      me.stderr.on("data", onOutput);
      me.on("error", (err) => {
        if (child !== me) return;
        log.info("login", `could not run claude: ${err.message}`);
        finish("failed", "Could not run the Claude Code CLI (is it installed?).");
      });
      me.on("close", (code) => {
        if (child !== me) return;
        logStream.flush();
        log.info("login", `exited with code ${code}`);
        // Exit 0 is the CLI's own success signal; "Login successful." is
        // logged as a cross-check only.
        if (code === 0) {
          if (!isLoginSuccess(output)) log.info("login", "exit 0 without the usual success line");
          finish("success");
        } else {
          const reason = loginFailureReason(output);
          finish(
            "failed",
            reason ? redactor.redact(reason) : `Claude Code exited with code ${code}.`
          );
        }
      });
      timer = setTimeout(() => {
        log.info("login", "timed out after 10 minutes; stopped");
        finish("failed", "The sign-in took longer than 10 minutes. Start again.");
      }, LOGIN_TIMEOUT_MS);
      return { ok: true };
    },

    /** @param {unknown} raw */
    submitCode(raw) {
      if (!child || state.phase !== "awaiting_code") {
        return { ok: false, error: "No sign-in is waiting for a code. Start again." };
      }
      const v = validateLoginCode(raw);
      if (!v.ok) return v;
      redactor.addSecret(v.code);
      for (const part of v.code.split("#")) redactor.addSecret(part);
      state = { ...state, phase: "submitting", error: null };
      child.stdin.write(v.code + "\n");
      log.info("login", "code submitted (not logged)");
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        log.info("login", "no answer 60 s after the code; stopped");
        finish("failed", "Claude Code did not answer after the code. Start again.");
      }, SUBMIT_TIMEOUT_MS);
      return { ok: true };
    },

    cancel() {
      if (!child) return;
      log.info("login", "cancelled by the owner");
      finish("idle");
      state = { phase: "idle", url: null, error: null, startedAt: null };
    },
  };
}
