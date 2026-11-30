/**
 * @vitest-environment jsdom
 *
 * The public site exists only on the showcase (INSTANCE_MODE=showcase). On a
 * real instance, /, /how-it-works and /manifesto all behave like `/` always
 * has: /config once the instance has a token, /welcome before.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ mode: undefined as string | undefined, firstRun: true }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/core/config-facade", () => ({
  getConfig: (k: string) => (k === "INSTANCE_MODE" ? state.mode : undefined),
}));
vi.mock("@/core/first-run", () => ({
  rehydrateBootstrapAsync: vi.fn(async () => {}),
  isFirstRunMode: () => state.firstRun,
}));
vi.mock("@/../app/landing/fonts", () => ({
  wix: { variable: "font-wix" },
  signatureFont: { variable: "font-signature" },
}));
vi.mock("@/../app/landing/github-stars", async (orig) => ({
  ...(await orig<typeof import("@/../app/landing/github-stars")>()),
  getGitHubStars: vi.fn(async () => null),
}));

import HomePage from "@/../app/page";
import HowItWorksPage from "@/../app/how-it-works/page";
import ManifestoPage from "@/../app/manifesto/page";

const PAGES = { "/": HomePage, "/how-it-works": HowItWorksPage, "/manifesto": ManifestoPage };

beforeEach(() => {
  state.mode = undefined;
  state.firstRun = true;
});
afterEach(() => vi.clearAllMocks());

describe("public pages are showcase-only", () => {
  for (const [route, Page] of Object.entries(PAGES)) {
    it(`${route}: served in showcase mode`, async () => {
      state.mode = "showcase";
      await expect(Page()).resolves.toBeTruthy();
    });
    it(`${route}: a fresh instance goes to /welcome`, async () => {
      await expect(Page()).rejects.toThrow("REDIRECT:/welcome");
    });
    it(`${route}: a set-up instance goes to /config`, async () => {
      state.mode = "personal";
      state.firstRun = false;
      await expect(Page()).rejects.toThrow("REDIRECT:/config");
    });
  }
});
