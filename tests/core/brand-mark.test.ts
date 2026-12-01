import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MARK, faviconSvg, markSvg } from "@/core/constants/brand-mark";

/**
 * The Doggybrain mark (César's face on a doggy bag, the brain peeking out)
 * has one source: src/core/constants/brand-mark.ts. `app/icon.svg` is a
 * static copy (Next serves it as the favicon); regenerate it with
 *   npx tsx -e 'import {faviconSvg} from "./src/core/constants/brand-mark"; process.stdout.write(faviconSvg())' > app/icon.svg
 */
describe("brand mark", () => {
  it("app/icon.svg is the current faviconSvg()", () => {
    const file = readFileSync(path.join(process.cwd(), "app/icon.svg"), "utf8");
    expect(file).toBe(faviconSvg());
  });

  it("the favicon follows the browser theme and uses the simplified face", () => {
    const svg = faviconSvg();
    expect(svg).toContain("prefers-color-scheme: dark");
    expect(svg).toContain(`viewBox="${MARK.tightViewBox}"`);
    expect(svg).toContain(`stroke-width="${MARK.small.bagStroke}"`);
    expect(svg).not.toContain(MARK.smile);
  });

  it("markSvg draws the doggy bag, brain, ears and face", () => {
    const svg = markSvg({ width: 40, height: 40, outline: "#FAF9F7" });
    expect(svg).toContain(`viewBox="${MARK.viewBox}"`);
    for (const d of [MARK.brain, MARK.bag, ...MARK.ears, MARK.smile, MARK.tongue]) {
      expect(svg).toContain(`d="${d}"`);
    }
    expect(svg.match(/<circle /g)).toHaveLength(2);
    // The eyes and smile stay ink on the paper bag whatever the outline.
    expect(svg).toContain(`r="${MARK.eyes[0].r}" fill="${MARK.ink}"`);
    expect(svg).toContain(`stroke="#FAF9F7" stroke-width="${MARK.bagStroke}"`);
  });
});
