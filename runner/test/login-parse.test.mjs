import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  extractLoginUrl,
  isCodePrompt,
  isIncompleteCode,
  isLoginSuccess,
  loginFailureReason,
  parseAuthStatus,
  validateLoginCode,
} from "../src/login-parse.mjs";

const fx = (name) => fs.readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");

describe("sign-in URL extraction", () => {
  it("reads the URL from `claude auth login` over pipes (2.1.332 capture)", () => {
    const out = fx("login-pipe.stdout.txt");
    expect(extractLoginUrl(out)).toBe(
      "https://claude.ai/oauth/authorize?z-05t3gbByjEgsT_yBvGmRqqCE8BitGPDFqlBI-A-Pij0"
    );
    expect(isCodePrompt(out)).toBe(true);
  });

  it("reads the URL from a PTY capture with ANSI and OSC 8 hyperlinks", () => {
    expect(extractLoginUrl(fx("setup-token-pty.txt"))).toBe(
      "https://claude.ai/oauth/authorize?IOYZpr1RXTSlIsAcMGZLAy6VzDsPjg1-065Eh1Fncuts"
    );
  });

  it("accepts the documented OAuth query form", () => {
    const u =
      "https://claude.ai/oauth/authorize?code=true&client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=x&code_challenge_method=S256&state=y";
    expect(extractLoginUrl(`visit:\n${u}\n`)).toBe(u);
  });

  it("refuses links to other hosts, plain http and non-OAuth paths", () => {
    expect(extractLoginUrl("https://evil.example/oauth/authorize?x=1")).toBeNull();
    expect(extractLoginUrl("https://claude.ai.evil.example/oauth/authorize")).toBeNull();
    expect(extractLoginUrl("http://claude.ai/oauth/authorize?x")).toBeNull();
    expect(extractLoginUrl("https://claude.ai/settings")).toBeNull();
    expect(extractLoginUrl("no url here")).toBeNull();
  });

  it("skips a bad URL and finds the good one after it", () => {
    expect(
      extractLoginUrl("see https://example.com/oauth/x then https://claude.ai/oauth/authorize?abc.")
    ).toBe("https://claude.ai/oauth/authorize?abc");
  });
});

describe("sign-in outcome", () => {
  it("detects success, failure and the incomplete-code prompt", () => {
    expect(isLoginSuccess("Login successful.\n")).toBe(true);
    expect(loginFailureReason(fx("login-bad-code.stderr.txt"))).toMatch(
      /^That code wasn't accepted/
    );
    expect(loginFailureReason("all good")).toBeNull();
    expect(
      isIncompleteCode(
        "That doesn't look like the full code. Copy all of it, including the # in the middle."
      )
    ).toBe(true);
    expect(isCodePrompt("Paste code here > ")).toBe(true);
  });
});

describe("pasted code validation", () => {
  it("accepts code#state and trims whitespace", () => {
    expect(validateLoginCode("  abcDEF123_-xyz#state-123 \n")).toEqual({
      ok: true,
      code: "abcDEF123_-xyz#state-123",
    });
  });
  it("refuses empty, missing #, control characters and newlines", () => {
    expect(validateLoginCode("").ok).toBe(false);
    expect(validateLoginCode(undefined).ok).toBe(false);
    expect(validateLoginCode("abcdef").ok).toBe(false);
    expect(validateLoginCode("abc#def\nrm -rf /").ok).toBe(false);
    expect(validateLoginCode("abc def#ghi").ok).toBe(false);
    expect(validateLoginCode("abc\u0003#def").ok).toBe(false);
    expect(validateLoginCode("#abc").ok).toBe(false);
    expect(validateLoginCode("a".repeat(2000) + "#b").ok).toBe(false);
  });
});

describe("auth status parsing", () => {
  it("reads a logged-out status", () => {
    const s = parseAuthStatus(fx("auth-status.logged-out.json"));
    expect(s).toMatchObject({ parsed: true, loggedIn: false, email: null });
  });
  it("reads a claude.ai login with account and plan", () => {
    const s = parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: "claude.ai",
        email: "owner@example.com",
        orgName: "Org",
        subscriptionType: "max",
        planTier: "max_5x",
      })
    );
    expect(s).toMatchObject({
      loggedIn: true,
      authMethod: "claude.ai",
      email: "owner@example.com",
      subscriptionType: "max",
    });
  });
  it("treats garbage as not connected", () => {
    expect(parseAuthStatus("not json")).toEqual({ loggedIn: false, parsed: false });
    expect(parseAuthStatus('{"loggedIn":"yes"}').loggedIn).toBe(false);
  });
});
