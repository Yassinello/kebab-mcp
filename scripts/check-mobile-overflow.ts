/**
 * UX audit 2026-11 (U2) — no dashboard tab may scroll sideways on a phone.
 *
 * Loads every /config page and Settings section at 390 px wide against a running instance and
 * asserts `document.scrollingElement.scrollWidth <= 390`. Not part of CI
 * (it needs a started server and a browser):
 *
 *   npx next start -p 3501   # with ADMIN_AUTH_TOKEN set
 *   ADMIN_AUTH_TOKEN=… npm run test:mobile-overflow
 *
 * Env:
 *   BASE_URL          default http://localhost:3501
 *   ADMIN_AUTH_TOKEN  admin token (falls back to MCP_AUTH_TOKEN)
 *   CHROME_PATH       a Chrome / Chromium binary when Playwright's own
 *                     browser is not installed
 *   SHOTS_DIR         optional: save a full-page screenshot per tab
 *   WIDTH             default 390
 */
import { chromium } from "@playwright/test";

// Simplification 2026-11: the sidebar pages (Profiles v3: and one profile), every Settings section
// (developer sections included), and the legacy ids that land elsewhere.
const TABS = [
  "overview",
  "inbox",
  "profile",
  "skills",
  "memory",
  "memory&section=search",
  "memory&section=storage",
  "connectors",
  "profiles",
  "profiles&id=default",
  "devices",
  "activity",
  "settings",
  "settings&section=storage",
  "settings&section=data",
  "settings&section=health",
  "settings&section=health&sub=logs",
  "settings&section=documentation",
  "settings&section=tools",
  "settings&section=tools&sub=custom",
  "settings&section=playground",
  // Legacy ids: aliased (Inbox, Activity, AI clients) or redirected to a
  // Settings section.
  "proposals",
  "approvals",
  "clients",
  "logs",
  "tools",
  "health",
];

async function main(): Promise<void> {
  const base = (process.env.BASE_URL || "http://localhost:3501").replace(/\/$/, "");
  const token = process.env.ADMIN_AUTH_TOKEN || process.env.MCP_AUTH_TOKEN;
  if (!token) throw new Error("Set ADMIN_AUTH_TOKEN (or MCP_AUTH_TOKEN).");
  const width = Number(process.env.WIDTH || "390");
  const shots = process.env.SHOTS_DIR;
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  const failures: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.goto(`${base}/config?token=${encodeURIComponent(token)}`);
    for (const tab of TABS) {
      await page.goto(`${base}/config?tab=${tab}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      const scrollWidth = await page.evaluate(
        () => (document.scrollingElement ?? document.documentElement).scrollWidth
      );
      const ok = scrollWidth <= width;
      console.log(`${ok ? "ok  " : "FAIL"} ${tab.padEnd(34)} scrollWidth=${scrollWidth}`);
      if (!ok) failures.push(`${tab} (${scrollWidth}px)`);
      const file = tab.replace(/[^a-z0-9-]+/gi, "_");
      if (shots) await page.screenshot({ path: `${shots}/${file}-${width}.png`, fullPage: true });
    }
  } finally {
    await browser.close();
  }
  if (failures.length > 0) {
    console.error(`\nHorizontal scroll at ${width}px on: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log(`\nNo horizontal scroll at ${width}px on ${TABS.length} tabs.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
