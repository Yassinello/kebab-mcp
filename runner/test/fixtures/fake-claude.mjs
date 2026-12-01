#!/usr/bin/env node
// A stand-in for the Claude Code CLI, reproducing the output observed with
// 2.1.332 (docs/research/2026-11-runner-r0-findings.md). Used by the tests
// and for a local dry run of the page without an account.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2).join(" ");
const cfgDir = process.env.CLAUDE_CONFIG_DIR ?? "/nonexistent";
const creds = path.join(cfgDir, ".credentials.json");

if (args === "--version") {
  console.log("2.1.332 (Claude Code)");
} else if (args === "auth status --json") {
  const loggedIn = fs.existsSync(creds);
  const out = loggedIn
    ? {
        loggedIn: true,
        authMethod: "claude.ai",
        apiProvider: "firstParty",
        email: "owner@example.com",
        orgName: "Owner's Organization",
        subscriptionType: "max",
        planTier: "max_5x",
      }
    : { loggedIn: false, authMethod: "none", apiProvider: "firstParty" };
  console.log(JSON.stringify(out, null, 2));
  process.exit(loggedIn ? 0 : 1);
} else if (args === "auth login --claudeai") {
  process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\n");
  process.stdout.write(
    "https://claude.ai/oauth/authorize?z-05t3gbByjEgsT_yBvGmRqqCE8BitGPDFqlBI-A-Pij0\n"
  );
  process.stdout.write("Paste code here if prompted > ");
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const code = line.trim();
    if (!code.includes("#")) {
      process.stderr.write(
        "That doesn't look like the full code. Copy all of it, including the # in the middle.\n"
      );
      process.stdout.write("Paste code here if prompted > ");
      return;
    }
    if (code.startsWith("good")) {
      fs.mkdirSync(cfgDir, { recursive: true });
      fs.writeFileSync(
        creds,
        JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-fake" } }),
        { mode: 0o600 }
      );
      process.stdout.write("Login successful.\n");
      process.exit(0);
    }
    process.stderr.write(
      "Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.\n"
    );
    process.exit(1);
  });
} else if (args === "plugin list") {
  console.log("Installed plugins:\n  telegram@claude-plugins-official (enabled)");
} else if (args.startsWith("--channels ")) {
  // The banner, then what a conversation looks like on the session's
  // screen: the supervisor must never log the latter.
  console.log("Claude Code v2.1.332");
  console.log("fake channel session running");
  setTimeout(() => {
    process.stdout.write('<channel source="telegram" user="owner">my secret plan is pineapple');
    process.stdout.write(" and my pin is 4242</channel>\n");
  }, 50);
  // What the plugin would see: where its state is, and no secret.
  if (process.env.TELEGRAM_STATE_DIR) {
    fs.writeFileSync(
      path.join(process.env.TELEGRAM_STATE_DIR, "fake-session.json"),
      JSON.stringify({ args, cwd: process.cwd(), envKeys: Object.keys(process.env).sort() })
    );
  }
  setInterval(() => {}, 1000);
} else {
  process.stderr.write(`fake-claude: unsupported arguments: ${args}\n`);
  process.exit(2);
}
