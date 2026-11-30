import { describe, expect, it } from "vitest";
import {
  createRateLimiter,
  createSessionStore,
  isSameOrigin,
  parseCookies,
  safeEqual,
  sessionCookie,
} from "../src/auth.mjs";

describe("password comparison", () => {
  it("is exact", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "abc")).toBe(false);
    expect(safeEqual(undefined, "abc")).toBe(false);
  });
});

describe("sessions and CSRF", () => {
  it("creates random sessions that expire", () => {
    let t = 0;
    const s = createSessionStore({ now: () => t, ttlMs: 1000 });
    const a = s.create();
    const b = s.create();
    expect(a.id).not.toBe(b.id);
    expect(a.id.length).toBeGreaterThanOrEqual(43);
    expect(s.get(a.id)).toEqual(a);
    t = 1000;
    expect(s.get(a.id)).toBeNull();
    expect(s.get("")).toBeNull();
    expect(s.get(undefined)).toBeNull();
  });
  it("checks the CSRF token of the session only", () => {
    const s = createSessionStore();
    const a = s.create();
    const b = s.create();
    expect(s.checkCsrf(a, a.csrf)).toBe(true);
    expect(s.checkCsrf(a, b.csrf)).toBe(false);
    expect(s.checkCsrf(a, "")).toBe(false);
    expect(s.checkCsrf(a, null)).toBe(false);
    expect(s.checkCsrf(null, a.csrf)).toBe(false);
  });
  it("destroys a session on sign-out", () => {
    const s = createSessionStore();
    const a = s.create();
    s.destroy(a.id);
    expect(s.get(a.id)).toBeNull();
  });
});

describe("password form rate limit", () => {
  it("blocks a client after 5 failures for the window, then lets it back", () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t, windowMs: 60_000, perKey: 5, global: 100 });
    for (let i = 0; i < 5; i++) {
      expect(l.check("1.2.3.4").allowed).toBe(true);
      l.fail("1.2.3.4");
    }
    const blocked = l.check("1.2.3.4");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(60);
    expect(l.check("5.6.7.8").allowed).toBe(true);
    t = 60_001;
    expect(l.check("1.2.3.4").allowed).toBe(true);
  });
  it("blocks everyone after the global budget, whatever the address", () => {
    const l = createRateLimiter({ perKey: 5, global: 3 });
    l.fail("a");
    l.fail("b");
    l.fail("c");
    expect(l.check("d").allowed).toBe(false);
  });
  it("forgets a client's failures after a success", () => {
    const l = createRateLimiter({ perKey: 2, global: 100 });
    l.fail("a");
    l.succeed("a");
    l.fail("a");
    expect(l.check("a").allowed).toBe(true);
  });
});

describe("cookies and origin", () => {
  it("parses cookies and builds an HttpOnly, SameSite=Strict session cookie", () => {
    expect(parseCookies("a=1; runner_sid=xyz; a=2")).toEqual({ a: "1", runner_sid: "xyz" });
    expect(parseCookies(undefined)).toEqual({});
    const c = sessionCookie("abc", { secure: true });
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Strict");
    expect(c).toContain("Secure");
    expect(sessionCookie("abc", { secure: false })).not.toContain("Secure");
  });
  it("accepts same-origin requests and refuses cross-site ones", () => {
    expect(isSameOrigin({ host: "runner.example", origin: "https://runner.example" })).toBe(true);
    expect(isSameOrigin({ host: "runner.example" })).toBe(true);
    expect(isSameOrigin({ host: "runner.example", origin: "https://evil.example" })).toBe(false);
    expect(isSameOrigin({ host: "runner.example", origin: "null" })).toBe(false);
    expect(isSameOrigin({ host: "runner.example", "sec-fetch-site": "cross-site" })).toBe(false);
    expect(
      isSameOrigin(
        {
          host: "internal:8080",
          "x-forwarded-host": "runner.example",
          origin: "https://runner.example",
        },
        { trustProxy: true }
      )
    ).toBe(true);
    expect(
      isSameOrigin({
        host: "internal:8080",
        "x-forwarded-host": "runner.example",
        origin: "https://runner.example",
      })
    ).toBe(false);
  });
});
