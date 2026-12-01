import { describe, expect, it } from "vitest";
import {
  clientAddress,
  createRateLimiter,
  createSessionStore,
  isSameOrigin,
  normalizeIp,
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
  it("locks a client out after 5 failures, then lets it back", () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t, baseLockMs: 60_000, freeFailures: 5 });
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
  it("doubles the lockout at each further failure, up to the cap", () => {
    let t = 0;
    const l = createRateLimiter({
      now: () => t,
      baseLockMs: 60_000,
      maxLockMs: 300_000,
      freeFailures: 5,
    });
    for (let i = 0; i < 5; i++) l.fail("a");
    expect(l.check("a").retryAfterSec).toBe(60);
    t = 61_000;
    l.fail("a");
    expect(l.check("a").retryAfterSec).toBe(120);
    t = 200_000;
    l.fail("a");
    expect(l.check("a").retryAfterSec).toBe(240);
    t = 500_000;
    l.fail("a");
    expect(l.check("a").retryAfterSec).toBe(300);
  });
  it("never locks everyone: failures from many addresses do not block the owner", () => {
    const l = createRateLimiter({ freeFailures: 5 });
    for (let i = 0; i < 1000; i++) l.fail(`10.0.${i >> 8}.${i & 255}`);
    expect(l.check("203.0.113.7").allowed).toBe(true);
  });
  it("forgets a client's failures after a success, or after a quiet day", () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t, freeFailures: 2, forgetMs: 1000 });
    l.fail("a");
    l.succeed("a");
    l.fail("a");
    expect(l.check("a").allowed).toBe(true);
    t = 2000;
    l.fail("a");
    expect(l.check("a").allowed).toBe(true);
  });
  it("keeps memory bounded", () => {
    const l = createRateLimiter({ maxKeys: 100 });
    for (let i = 0; i < 500; i++) l.fail(`k${i}`);
    expect(l.size()).toBe(100);
  });
});

describe("client address", () => {
  const req = (xff, peer = "10.0.0.2") => ({
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
    socket: { remoteAddress: peer },
  });
  it("uses the socket address unless a proxy is trusted", () => {
    expect(clientAddress(req("6.6.6.6"))).toBe("10.0.0.2");
    expect(clientAddress(req(undefined, "::ffff:192.0.2.9"))).toBe("192.0.2.9");
  });
  it("behind a trusted proxy, takes the right-most entry, not the client-chosen first one", () => {
    const o = { trustProxy: true, hops: 1 };
    expect(clientAddress(req("6.6.6.6, 203.0.113.7"), o)).toBe("203.0.113.7");
    expect(clientAddress(req("203.0.113.7"), o)).toBe("203.0.113.7");
    expect(
      clientAddress(req("1.1.1.1, 203.0.113.7, 10.1.1.1"), { trustProxy: true, hops: 2 })
    ).toBe("203.0.113.7");
    // Rotating the spoofed part does not change the key.
    expect(clientAddress(req("9.9.9.9, 203.0.113.7"), o)).toBe("203.0.113.7");
    expect(clientAddress(req("garbage"), o)).toBe("10.0.0.2");
    expect(clientAddress(req(undefined), o)).toBe("10.0.0.2");
  });
  it("counts an IPv6 client by its /64", () => {
    expect(normalizeIp("2001:db8:0:1::5")).toBe("2001:db8:0:1::/64");
    expect(normalizeIp("2001:0db8:0000:0001:ffff:0:0:9")).toBe("2001:db8:0:1::/64");
    expect(normalizeIp("not an ip")).toBe("unknown");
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
